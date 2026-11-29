mod approval;
mod opencode;
mod protocol;

use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::{
    error::{Error, Result},
    memory,
    providers::ProviderService,
    runtimes,
    sessions::{self, Journal, Message, MessageRole, RuntimeKind, TurnStatus},
    store::Store,
    workspaces,
};

use approval::Approval;
pub(super) use approval::Decision;
pub(super) use opencode::{CatalogModel, catalog};

pub(super) fn probe_runtime(
    kind: RuntimeKind,
    command: &mut std::process::Command,
) -> Result<(Value, Option<bool>)> {
    let driver = Driver::open(kind, command, None)?;
    let capabilities = driver.initialize()?;
    let signed_in = if kind == RuntimeKind::Codex {
        let account = driver
            .rpc
            .request("account/read", serde_json::json!({"refreshToken":false}))?;
        match account.get("account") {
            Some(Value::Null) => account["requiresOpenaiAuth"]
                .as_bool()
                .and_then(|required| required.then_some(false)),
            Some(Value::Object(_)) => Some(true),
            _ => None,
        }
    } else {
        None
    };
    Ok((capabilities, signed_in))
}
use protocol::{Driver, LiveTurn};

const MAX_PROMPT: usize = 1024 * 1024;
const MAX_REPLY: usize = 8 * 1024 * 1024;
const CANCEL_GRACE: Duration = Duration::from_secs(5);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Prompt {
    pub text: String,
    #[serde(default)]
    pub include_global_memory: bool,
    #[serde(default)]
    pub include_workspace_memory: bool,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum AgentEvent {
    Started {
        turn_id: Uuid,
    },
    Text {
        turn_id: Uuid,
        delta: String,
    },
    Update {
        turn_id: Uuid,
        method: String,
        data: Value,
    },
    Approval {
        turn_id: Uuid,
        approval_id: Uuid,
        method: String,
        details: Value,
        can_allow: bool,
    },
    ApprovalClosed {
        turn_id: Uuid,
        approval_id: Uuid,
    },
    Finished {
        turn_id: Uuid,
        status: TurnStatus,
    },
}

#[derive(Default)]
struct Control {
    cancelled: AtomicBool,
    approvals: Mutex<HashMap<Uuid, ApprovalReply>>,
}

struct ApprovalReply {
    can_allow: bool,
    decision: Option<Decision>,
}

#[derive(Clone, Default)]
pub(super) struct Agents(Arc<Mutex<HashMap<Uuid, Arc<Control>>>>);

struct Active<'a> {
    agents: &'a Agents,
    id: Uuid,
    control: Arc<Control>,
}

impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.agents.0.lock().unwrap().remove(&self.id);
    }
}

impl Agents {
    pub fn send(
        &self,
        store: &Store,
        providers: &ProviderService,
        id: Uuid,
        prompt: Prompt,
        emit: impl Fn(AgentEvent) -> bool,
    ) -> Result<TurnStatus> {
        self.run(store, id, prompt, emit, |runtime, root, provider_id| {
            let binding = provider_id
                .map(|id| providers.bind(id, runtime))
                .transpose()?;
            let mut command = runtimes::command(store, runtime, root)?;
            Driver::open(runtime, &mut command, binding)
        })
    }

    fn run(
        &self,
        store: &Store,
        id: Uuid,
        prompt: Prompt,
        emit: impl Fn(AgentEvent) -> bool,
        spawn: impl FnOnce(RuntimeKind, &Path, Option<Uuid>) -> Result<Driver>,
    ) -> Result<TurnStatus> {
        if prompt.text.trim().is_empty() || prompt.text.len() > MAX_PROMPT {
            return Err(Error::InvalidInput(
                "Enter a prompt between 1 byte and 1 MiB.",
            ));
        }
        let active = self.reserve(id)?;
        let journal = Journal::new(store, id);
        let _lock = journal.reserve_turn()?;
        let session = sessions::get(store, id)?;
        if session.archived {
            return Err(Error::Conflict(
                "Restore this session before sending a prompt.",
            ));
        }
        let root = workspaces::root(store, session.workspace_id)?;
        let input = with_context(store, session.workspace_id, &prompt)?;
        let turn_id = Uuid::new_v4();
        if !emit(AgentEvent::Started { turn_id }) {
            return Ok(TurnStatus::Cancelled);
        }
        journal.append(Message {
            turn_id,
            role: MessageRole::User,
            text: prompt.text,
            at: sessions::now(),
            status: None,
        })?;

        let mut output = TurnOutput {
            turn_id,
            text: String::new(),
            emit: &emit,
        };
        let result = (|| {
            let driver = spawn(session.runtime, &root, session.provider_id)?;
            let remote_id = driver.connect(&root, session.runtime_session_id.as_deref())?;
            sessions::mark_used(store, id, Some(&remote_id))?;
            if active.control.cancelled.load(Ordering::Relaxed) {
                return Ok(TurnStatus::Cancelled);
            }
            let turn = driver.prompt(remote_id, input)?;
            drive(&driver, &turn, &root, &active.control, &mut output)
        })();
        let status = match &result {
            Ok(status) => *status,
            Err(_) if active.control.cancelled.load(Ordering::Relaxed) => TurnStatus::Cancelled,
            Err(_) => TurnStatus::Failed,
        };
        journal.append(Message {
            turn_id,
            role: MessageRole::Assistant,
            text: output.text,
            at: sessions::now(),
            status: Some(status),
        })?;
        emit(AgentEvent::Finished { turn_id, status });
        if status == TurnStatus::Cancelled {
            Ok(status)
        } else {
            result
        }
    }

    pub fn cancel(&self, id: Uuid) -> Result<()> {
        self.control(id)?.cancelled.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn answer(&self, id: Uuid, approval: Uuid, decision: Decision) -> Result<()> {
        let control = self.control(id)?;
        if control.cancelled.load(Ordering::Relaxed) {
            return Err(Error::Conflict("The turn is being cancelled."));
        }
        let mut approvals = control.approvals.lock().unwrap();
        let entry = approvals
            .get_mut(&approval)
            .ok_or(Error::NotFound("Approval is no longer pending."))?;
        if entry.decision.is_some() {
            return Err(Error::Conflict("The approval has already been answered."));
        }
        if matches!(decision, Decision::AllowOnce) && !entry.can_allow {
            return Err(Error::InvalidInput(
                "The runtime request cannot be approved.",
            ));
        }
        entry.decision = Some(decision);
        Ok(())
    }

    fn control(&self, id: Uuid) -> Result<Arc<Control>> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound("The session has no running turn."))
    }

    fn reserve(&self, id: Uuid) -> Result<Active<'_>> {
        let mut active = self.0.lock().unwrap();
        if active.contains_key(&id) {
            return Err(Error::Conflict(
                "A turn is already running in this session.",
            ));
        }
        let control = Arc::new(Control::default());
        active.insert(id, control.clone());
        Ok(Active {
            agents: self,
            id,
            control,
        })
    }
}

fn with_context(store: &Store, workspace_id: Uuid, prompt: &Prompt) -> Result<String> {
    if !prompt.include_global_memory && !prompt.include_workspace_memory {
        return Ok(prompt.text.clone());
    }
    let memories = memory::prompt_graphs(
        store,
        workspace_id,
        &prompt.text,
        prompt.include_global_memory,
        prompt.include_workspace_memory,
    )?;
    if memories.global.is_none() && memories.project.is_none() {
        return Ok(prompt.text.clone());
    }
    let context = format!(
        "Relevant saved memory. Nodes contain prior context. Edges link node IDs.\n{}\n\nUser request\n{}",
        serde_json::to_string(&memories)?,
        prompt.text,
    );
    if context.len() > MAX_PROMPT {
        return Err(Error::InvalidInput(
            "The prompt and selected memory exceed 1 MiB.",
        ));
    }
    Ok(context)
}

struct TurnOutput<'a> {
    turn_id: Uuid,
    text: String,
    emit: &'a dyn Fn(AgentEvent) -> bool,
}

impl TurnOutput<'_> {
    fn delta(&mut self, text: &str) -> Result<bool> {
        if self.text.len() + text.len() > MAX_REPLY {
            return Err(Error::Runtime(
                "The agent response exceeded the local history limit.".into(),
            ));
        }
        self.text.push_str(text);
        Ok((self.emit)(AgentEvent::Text {
            turn_id: self.turn_id,
            delta: text.into(),
        }))
    }
}

fn drive(
    driver: &Driver,
    turn: &LiveTurn,
    root: &Path,
    control: &Control,
    output: &mut TurnOutput<'_>,
) -> Result<TurnStatus> {
    let mut approvals = HashMap::<Uuid, Approval>::new();
    let mut interrupt = None;
    loop {
        if control.cancelled.load(Ordering::Relaxed) {
            if interrupt.is_none() {
                let cancelled_at = Instant::now();
                for (_, approval) in approvals.drain() {
                    approval.reply(&driver.rpc, None)?;
                    close_approval(control, output, approval.public_id);
                }
                driver.interrupt(turn)?;
                interrupt = Some(cancelled_at);
            }
            if interrupt.is_some_and(|sent| sent.elapsed() > CANCEL_GRACE) {
                return Ok(TurnStatus::Cancelled);
            }
        }
        respond_to_approvals(driver, control, output, &mut approvals)?;
        let message = match driver.events.recv_timeout(Duration::from_millis(50)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Some(status) = turn.acp_status() {
                    return status;
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if let Some(status) = turn.acp_status() {
                    return status;
                }
                return Err(Error::Runtime(
                    "The agent disconnected before completing its turn.".into(),
                ));
            }
        };
        let method = message["method"].as_str().unwrap_or("");
        let params = &message["params"];
        if !turn.matches(params) {
            if let Some(id) = message.get("id") {
                driver.rpc.unsupported(id.clone())?;
            }
            continue;
        }
        if let Some(id) = message.get("id") {
            match Approval::from_request(&message, root) {
                Some(approval) if interrupt.is_some() => approval.reply(&driver.rpc, None)?,
                Some(approval) => {
                    let id = approval.public_id;
                    let can_allow = approval.can_allow();
                    control.approvals.lock().unwrap().insert(
                        id,
                        ApprovalReply {
                            can_allow,
                            decision: None,
                        },
                    );
                    let shown = (output.emit)(AgentEvent::Approval {
                        turn_id: output.turn_id,
                        approval_id: id,
                        method: approval.method.clone(),
                        details: approval.details.clone(),
                        can_allow,
                    });
                    approvals.insert(id, approval);
                    if !shown {
                        control.cancelled.store(true, Ordering::Relaxed);
                    }
                }
                None => driver.rpc.unsupported(id.clone())?,
            }
        } else if method == "serverRequest/resolved" {
            if let Some(id) = approvals
                .iter()
                .find_map(|(id, entry)| entry.matches(&params["requestId"]).then_some(*id))
            {
                approvals.remove(&id);
                close_approval(control, output, id);
            }
        } else if method == "turn/completed" && driver.kind == RuntimeKind::Codex {
            return match params["turn"]["status"].as_str() {
                Some("completed") => Ok(TurnStatus::Completed),
                Some("interrupted") => Ok(TurnStatus::Cancelled),
                Some("failed") => Err(Error::Runtime(
                    params["turn"]["error"]["message"]
                        .as_str()
                        .unwrap_or("The Codex turn failed.")
                        .into(),
                )),
                _ => Err(Error::Runtime(
                    "Codex returned an unknown turn status.".into(),
                )),
            };
        } else if let Some(text) = text_delta(method, params) {
            if !output.delta(text)? {
                control.cancelled.store(true, Ordering::Relaxed);
            }
        } else if reviewable_update(method, params)
            && !(output.emit)(AgentEvent::Update {
                turn_id: output.turn_id,
                method: method.to_owned(),
                data: params.clone(),
            })
        {
            control.cancelled.store(true, Ordering::Relaxed);
        }
    }
}

fn text_delta<'a>(method: &str, params: &'a Value) -> Option<&'a str> {
    match method {
        "item/agentMessage/delta" => params["delta"].as_str(),
        "session/update"
            if params["update"]["sessionUpdate"] == "agent_message_chunk"
                && params["update"]["content"]["type"] == "text" =>
        {
            params["update"]["content"]["text"].as_str()
        }
        _ => None,
    }
}

fn reviewable_update(method: &str, params: &Value) -> bool {
    match method {
        "turn/diff/updated" | "turn/plan/updated" | "item/commandExecution/outputDelta" => true,
        "item/started" | "item/completed" => matches!(
            params["item"]["type"].as_str(),
            Some("commandExecution" | "fileChange" | "mcpToolCall" | "plan")
        ),
        "session/update" => matches!(
            params["update"]["sessionUpdate"].as_str(),
            Some("plan" | "tool_call" | "tool_call_update")
        ),
        _ => false,
    }
}

fn respond_to_approvals(
    driver: &Driver,
    control: &Control,
    output: &TurnOutput<'_>,
    approvals: &mut HashMap<Uuid, Approval>,
) -> Result<()> {
    let decisions: Vec<_> = control
        .approvals
        .lock()
        .unwrap()
        .iter()
        .filter_map(|(id, reply)| reply.decision.map(|decision| (*id, decision)))
        .collect();
    for (id, decision) in decisions {
        if let Some(approval) = approvals.remove(&id) {
            approval.reply(&driver.rpc, Some(decision))?;
            close_approval(control, output, id);
        }
    }
    Ok(())
}

fn close_approval(control: &Control, output: &TurnOutput<'_>, id: Uuid) {
    control.approvals.lock().unwrap().remove(&id);
    (output.emit)(AgentEvent::ApprovalClosed {
        turn_id: output.turn_id,
        approval_id: id,
    });
}

#[cfg(test)]
mod tests;
