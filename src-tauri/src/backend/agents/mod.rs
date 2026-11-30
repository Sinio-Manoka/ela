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
    checkpoints,
    error::{Error, Result},
    memory,
    permissions::{self, Verdict},
    providers::ProviderService,
    runtimes,
    sessions::{
        self, ApprovalRecord, Journal, Message, MessageRole, PlanStep, RuntimeKind, TraceEntry,
        TurnStatus,
    },
    store::Store,
    workspaces,
};

use approval::Approval;
pub(super) use approval::Decision;
pub(super) use opencode::{CatalogModel, catalog, test_connection};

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
pub(super) use protocol::RuntimeModel;
use protocol::{Driver, LiveTurn};

pub(super) fn runtime_models(
    kind: RuntimeKind,
    root: &Path,
    command: &mut std::process::Command,
) -> Result<Vec<RuntimeModel>> {
    Driver::open(kind, command, None)?.models(root)
}

const MAX_PROMPT: usize = 1024 * 1024;
const MAX_REPLY: usize = 8 * 1024 * 1024;
const CANCEL_GRACE: Duration = Duration::from_secs(5);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(750);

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
        record: Option<ApprovalRecord>,
    },
    TitleUpdated {
        turn_id: Uuid,
        title: String,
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
        self.run(
            store,
            id,
            prompt,
            emit,
            |runtime, root, provider_id, model_id| {
                let binding = provider_id
                    .map(|id| providers.bind(id, runtime, model_id))
                    .transpose()?;
                let mut command = runtimes::command(store, runtime, root)?;
                Driver::open(runtime, &mut command, binding)
            },
        )
    }

    fn run(
        &self,
        store: &Store,
        id: Uuid,
        prompt: Prompt,
        emit: impl Fn(AgentEvent) -> bool,
        spawn: impl FnOnce(RuntimeKind, &Path, Option<Uuid>, Option<&str>) -> Result<Driver>,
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
        journal.recover_before_prompt()?;
        let root = workspaces::root(store, session.workspace_id)?;
        let input = with_context(store, session.workspace_id, &prompt)?;
        let turn_id = Uuid::new_v4();
        let _ = checkpoints::capture(store, &root, id, turn_id);
        if !emit(AgentEvent::Started { turn_id }) {
            return Ok(TurnStatus::Cancelled);
        }
        if let Ok(Some(new_title)) = sessions::auto_rename_if_default(store, id, &prompt.text) {
            let _ = emit(AgentEvent::TitleUpdated {
                turn_id,
                title: new_title,
            });
        }
        journal.append(Message {
            turn_id,
            role: MessageRole::User,
            text: prompt.text,
            at: sessions::now(),
            status: None,
            trace: Vec::new(),
        })?;

        let mut output = TurnOutput {
            turn_id,
            text: String::new(),
            trace: Vec::new(),
            needs_separator: false,
            journal: &journal,
            last_saved: None,
            progress_changed: true,
            emit: &emit,
        };
        output.save_progress(false);
        let result = (|| {
            let mode = permissions::get(
                store,
                permissions::PermissionScope::Session { session_id: id },
            )?
            .effective_mode;
            let driver = spawn(
                session.runtime,
                &root,
                session.provider_id,
                session.model_id.as_deref(),
            )?;
            let remote_id = driver.connect(
                &root,
                session.runtime_session_id.as_deref(),
                mode,
                session.model_id.as_deref(),
            )?;
            sessions::mark_used(store, id, Some(&remote_id))?;
            if active.control.cancelled.load(Ordering::Relaxed) {
                return Ok(TurnStatus::Cancelled);
            }
            let turn = driver.prompt(remote_id, input, mode)?;
            drive(
                store,
                session.workspace_id,
                id,
                &driver,
                &turn,
                &root,
                &active.control,
                &mut output,
            )
        })();
        let status = match &result {
            Ok(status) => *status,
            Err(_) if active.control.cancelled.load(Ordering::Relaxed) => TurnStatus::Cancelled,
            Err(_) => TurnStatus::Failed,
        };
        output.finalize_tools(status);
        journal.append(Message {
            turn_id,
            role: MessageRole::Assistant,
            text: output.text,
            at: sessions::now(),
            status: Some(status),
            trace: output.trace,
        })?;
        if let Err(error) = journal.clear_progress() {
            tracing::warn!(?error, "Could not clear saved turn progress");
        }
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
    trace: Vec<TraceEntry>,
    needs_separator: bool,
    journal: &'a Journal,
    last_saved: Option<Instant>,
    progress_changed: bool,
    emit: &'a dyn Fn(AgentEvent) -> bool,
}

impl TurnOutput<'_> {
    fn save_progress(&mut self, force: bool) {
        if !self.progress_changed
            || (!force
                && self
                    .last_saved
                    .is_some_and(|last| last.elapsed() < PROGRESS_INTERVAL))
        {
            return;
        }
        self.last_saved = Some(Instant::now());
        match self.journal.save_progress(&Message {
            turn_id: self.turn_id,
            role: MessageRole::Assistant,
            text: self.text.clone(),
            at: sessions::now(),
            status: None,
            trace: self.trace.clone(),
        }) {
            Ok(()) => self.progress_changed = false,
            Err(error) => tracing::warn!(?error, "Could not save turn progress"),
        }
    }

    fn record_approval(
        &mut self,
        approval: &Approval,
        decision: Decision,
        automatic: bool,
    ) -> ApprovalRecord {
        self.close_pending_approval(approval.public_id);
        let request = approval.permission_request();
        let title = match request.tool {
            permissions::ToolCategory::Command => "Run a command",
            permissions::ToolCategory::FileWrite => "Edit files",
            permissions::ToolCategory::FileRead => "Read files",
            permissions::ToolCategory::Mcp => "Use an MCP tool",
            permissions::ToolCategory::Web => "Access the web",
            permissions::ToolCategory::Any => approval.details["toolCall"]["title"]
                .as_str()
                .unwrap_or("Use a tool"),
        };
        let record = ApprovalRecord {
            id: approval.public_id,
            title: title.chars().take(200).collect(),
            target: request.targets.join("\n"),
            allowed: matches!(decision, Decision::AllowOnce),
            automatic,
        };
        self.trace.push(TraceEntry::Approval {
            record: record.clone(),
        });
        self.progress_changed = true;
        record
    }

    fn record_pending_approval(&mut self, approval: &Approval) {
        self.trace.push(TraceEntry::PendingApproval {
            id: approval.public_id,
            target: approval.permission_request().targets.join("\n"),
        });
        self.progress_changed = true;
    }

    fn close_pending_approval(&mut self, id: Uuid) {
        self.trace.retain(|entry| !matches!(entry, TraceEntry::PendingApproval { id: pending, .. } if *pending == id));
        self.progress_changed = true;
    }

    fn record_plan(&mut self, method: &str, params: &Value) {
        let entries = match method {
            "turn/plan/updated" => params["plan"].as_array(),
            "session/update" if params["update"]["sessionUpdate"] == "plan" => {
                params["update"]["entries"].as_array()
            }
            _ => None,
        };
        let Some(entries) = entries else { return };
        let steps = entries
            .iter()
            .filter_map(|entry| {
                let label = entry["step"]
                    .as_str()
                    .or_else(|| entry["content"].as_str())?;
                let status = match entry["status"].as_str() {
                    Some("completed") => "done",
                    Some("inProgress" | "in_progress") => "running",
                    _ => "pending",
                };
                Some(PlanStep {
                    label: label.into(),
                    status: status.into(),
                })
            })
            .collect();
        self.trace
            .retain(|entry| !matches!(entry, TraceEntry::Plan { .. }));
        self.trace.push(TraceEntry::Plan { steps });
        self.progress_changed = true;
    }

    fn mark_tool_boundary(&mut self) {
        if !self.text.is_empty() {
            self.needs_separator = true;
        }
    }

    fn record_tool_update(&mut self, method: &str, params: &Value) {
        let Some(entry) = parse_tool_trace(method, params) else {
            return;
        };
        self.progress_changed = true;
        if let TraceEntry::Tool {
            ref id,
            ref running,
            ref done,
            ref detail,
            ref state,
            ..
        } = entry
        {
            for existing in &mut self.trace {
                if let TraceEntry::Tool {
                    id: existing_id,
                    running: existing_running,
                    done: existing_done,
                    detail: existing_detail,
                    state: existing_state,
                    ..
                } = existing
                {
                    if existing_id == id {
                        *existing_running = running.clone();
                        *existing_done = done.clone();
                        if detail.is_some() {
                            *existing_detail = detail.clone();
                        }
                        *existing_state = state.clone();
                        return;
                    }
                }
            }
        }
        self.trace.push(entry);
    }

    fn finalize_tools(&mut self, status: TurnStatus) {
        self.trace
            .retain(|entry| !matches!(entry, TraceEntry::PendingApproval { .. }));
        let fallback = match status {
            TurnStatus::Completed => "output-available",
            TurnStatus::Cancelled | TurnStatus::Failed | TurnStatus::Interrupted => "output-error",
        };
        for entry in &mut self.trace {
            if let TraceEntry::Tool { state, .. } = entry {
                if state == "input-available" || state == "input-streaming" {
                    *state = fallback.into();
                }
            }
        }
    }

    fn delta(&mut self, text: &str) -> Result<bool> {
        let separator = if self.needs_separator && !text.is_empty() {
            self.needs_separator = false;
            if !self.text.ends_with('\n') && !text.starts_with('\n') {
                "\n\n"
            } else {
                ""
            }
        } else {
            ""
        };
        if self.text.len() + separator.len() + text.len() > MAX_REPLY {
            return Err(Error::Runtime(
                "The agent response exceeded the local history limit.".into(),
            ));
        }
        self.text.push_str(separator);
        self.text.push_str(text);
        if !text.is_empty() {
            self.progress_changed = true;
            if let Some(TraceEntry::Text { text: last }) = self.trace.last_mut() {
                last.push_str(text);
            } else {
                self.trace.push(TraceEntry::Text {
                    text: text.to_owned(),
                });
            }
        }
        Ok((self.emit)(AgentEvent::Text {
            turn_id: self.turn_id,
            delta: text.into(),
        }))
    }
}

fn parse_tool_trace(method: &str, params: &Value) -> Option<TraceEntry> {
    if method == "item/started" || method == "item/completed" {
        let item = params["item"].as_object()?;
        let item_type = item.get("type").and_then(Value::as_str)?;
        if !matches!(
            item_type,
            "commandExecution" | "fileChange" | "mcpToolCall" | "webSearch"
        ) {
            return None;
        }
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("tool")
            .to_owned();
        let (tool, running, done) = match item_type {
            "commandExecution" => ("command", "Running command", "Ran command"),
            "fileChange" => ("edit_file", "Editing files", "Edited files"),
            "webSearch" => ("web_search", "Searching the web", "Searched the web"),
            _ => ("tool", "Calling tool", "Called tool"),
        };
        let detail = extract_trace_detail(&params["item"]);
        let status = item.get("status").and_then(Value::as_str).unwrap_or("");
        let state = if method == "item/completed" {
            if status == "failed" || status == "error" {
                "output-error"
            } else {
                "output-available"
            }
        } else {
            "input-available"
        };
        return Some(TraceEntry::Tool {
            id,
            tool: tool.into(),
            running: running.into(),
            done: done.into(),
            detail,
            state: state.into(),
        });
    }

    if method == "session/update" {
        let update = &params["update"];
        let kind = update["sessionUpdate"].as_str()?;
        if kind != "tool_call" && kind != "tool_call_update" {
            return None;
        }
        let id = update["toolCallId"].as_str().unwrap_or("tool").to_owned();
        let title = update["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Tool call")
            .trim()
            .to_owned();
        let tool_kind = update["kind"].as_str().unwrap_or(&title);
        let detail = extract_trace_detail(update);
        let status = update["status"].as_str().unwrap_or("in_progress");
        let state = match status {
            "completed" => "output-available",
            "failed" => "output-error",
            _ => "input-available",
        };
        return Some(TraceEntry::Tool {
            id,
            tool: format!("{tool_kind} {title}").to_lowercase(),
            running: title.clone(),
            done: title,
            detail,
            state: state.into(),
        });
    }

    None
}

fn extract_trace_detail(value: &Value) -> Option<String> {
    if let Some(cmd) = value["command"].as_str().filter(|s| !s.trim().is_empty()) {
        return Some(cmd.trim().to_owned());
    }
    if let Some(arr) = value["command"].as_array() {
        let joined: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
        if !joined.is_empty() {
            return Some(joined.join(" "));
        }
    }
    for key in ["path", "file_path", "filePath", "query", "pattern", "url"] {
        if let Some(s) = value[key].as_str().filter(|s| !s.trim().is_empty()) {
            return Some(s.trim().to_owned());
        }
    }
    if let Some(first) = value["changes"].as_array().and_then(|a| a.first()) {
        if let Some(path) = first["path"].as_str() {
            let count = value["changes"].as_array().map(|a| a.len()).unwrap_or(1);
            return Some(if count > 1 {
                format!("{path} (+{})", count - 1)
            } else {
                path.to_owned()
            });
        }
    }
    if let Some(first) = value["locations"].as_array().and_then(|a| a.first()) {
        if let Some(path) = first["path"].as_str() {
            return Some(path.to_owned());
        }
    }
    if value["rawInput"].is_object() {
        return extract_trace_detail(&value["rawInput"]);
    }
    value["toolName"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_owned())
}

fn drive(
    store: &Store,
    workspace_id: Uuid,
    session_id: Uuid,
    driver: &Driver,
    turn: &LiveTurn,
    root: &Path,
    control: &Control,
    output: &mut TurnOutput<'_>,
) -> Result<TurnStatus> {
    let mut approvals = HashMap::<Uuid, Approval>::new();
    let mut file_changes = HashMap::<String, Value>::new();
    let mut streamed_messages = std::collections::HashSet::new();
    let mut acp_completion = None;
    let mut interrupt = None;
    loop {
        output.save_progress(false);
        if control.cancelled.load(Ordering::Relaxed) {
            if interrupt.is_none() {
                let cancelled_at = Instant::now();
                for (_, approval) in approvals.drain() {
                    approval.reply(&driver.rpc, None)?;
                    output.close_pending_approval(approval.public_id);
                    close_approval(control, output, approval.public_id, None);
                }
                driver.interrupt(turn)?;
                interrupt = Some(cancelled_at);
            }
            if interrupt.is_some_and(|sent| sent.elapsed() > CANCEL_GRACE) {
                return Ok(TurnStatus::Cancelled);
            }
        }
        respond_to_approvals(driver, control, output, &mut approvals)?;
        let mut message = match driver.events.recv_timeout(Duration::from_millis(50)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if acp_completion.is_none() {
                    acp_completion = turn.acp_status();
                }
                if acp_completion.is_none() {
                    continue;
                }
                // The reader can queue the final update between the timeout and the response poll.
                match driver.events.try_recv() {
                    Ok(message) => message,
                    Err(_) => return acp_completion.take().unwrap(),
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if let Some(status) = acp_completion.take().or_else(|| turn.acp_status()) {
                    return status;
                }
                return Err(Error::Runtime(
                    "The agent disconnected before completing its turn.".into(),
                ));
            }
        };
        if message["method"] == "item/fileChange/requestApproval"
            && turn.matches(&message["params"])
        {
            let params = &mut message["params"];
            if let Some(changes) = params["itemId"]
                .as_str()
                .and_then(|id| file_changes.get(id))
            {
                params["changes"] = changes.clone();
            }
        }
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
                    let verdict = permissions::evaluate(
                        store,
                        workspace_id,
                        session_id,
                        approval.permission_request(),
                    )?;
                    match verdict {
                        Verdict::Allow | Verdict::Deny => {
                            let decision = if verdict == Verdict::Allow {
                                Decision::AllowOnce
                            } else {
                                Decision::Deny
                            };
                            approval.reply(&driver.rpc, Some(decision))?;
                            let record = output.record_approval(&approval, decision, true);
                            close_approval(control, output, approval.public_id, Some(record));
                        }
                        Verdict::Ask => {
                            let id = approval.public_id;
                            let can_allow = approval.can_allow();
                            control.approvals.lock().unwrap().insert(
                                id,
                                ApprovalReply {
                                    can_allow,
                                    decision: None,
                                },
                            );
                            output.record_pending_approval(&approval);
                            output.save_progress(true);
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
                output.close_pending_approval(id);
                close_approval(control, output, id, None);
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
            if method == "item/agentMessage/delta"
                && !text.is_empty()
                && let Some(id) = params["itemId"].as_str()
            {
                streamed_messages.insert(id.to_owned());
            }
            if !output.delta(text)? {
                control.cancelled.store(true, Ordering::Relaxed);
            }
        } else if driver.kind == RuntimeKind::Codex
            && method == "item/completed"
            && params["item"]["type"] == "agentMessage"
            && let Some(id) = params["item"]["id"].as_str()
            && streamed_messages.insert(id.to_owned())
            && let Some(text) = params["item"]["text"].as_str()
        {
            if !output.delta(text)? {
                control.cancelled.store(true, Ordering::Relaxed);
            }
        } else if reviewable_update(method, params) {
            output.record_plan(method, params);
            let item = &params["item"];
            if driver.kind == RuntimeKind::Codex
                && item["type"] == "fileChange"
                && let Some(id) = item["id"].as_str()
            {
                if method == "item/started" && item["changes"].is_array() {
                    file_changes.insert(id.to_owned(), item["changes"].clone());
                } else if method == "item/completed" {
                    file_changes.remove(id);
                }
            }
            if is_tool_update(method, params) {
                output.mark_tool_boundary();
                output.record_tool_update(method, params);
            }
            if !(output.emit)(AgentEvent::Update {
                turn_id: output.turn_id,
                method: method.to_owned(),
                data: params.clone(),
            }) {
                control.cancelled.store(true, Ordering::Relaxed);
            }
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

fn is_tool_update(method: &str, params: &Value) -> bool {
    match method {
        "item/started" | "item/completed" => matches!(
            params["item"]["type"].as_str(),
            Some("commandExecution" | "fileChange" | "mcpToolCall")
        ),
        "session/update" => matches!(
            params["update"]["sessionUpdate"].as_str(),
            Some("tool_call" | "tool_call_update")
        ),
        _ => false,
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
    output: &mut TurnOutput<'_>,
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
            let record = output.record_approval(&approval, decision, false);
            output.save_progress(true);
            close_approval(control, output, id, Some(record));
        }
    }
    Ok(())
}

fn close_approval(
    control: &Control,
    output: &TurnOutput<'_>,
    id: Uuid,
    record: Option<ApprovalRecord>,
) {
    control.approvals.lock().unwrap().remove(&id);
    (output.emit)(AgentEvent::ApprovalClosed {
        turn_id: output.turn_id,
        approval_id: id,
        record,
    });
}

#[cfg(test)]
mod tests;
