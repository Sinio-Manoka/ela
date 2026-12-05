use std::{
    collections::HashSet,
    path::Path,
    process::Command,
    sync::{atomic::{AtomicBool, Ordering}, mpsc},
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{Value, json};

use crate::backend::{
    error::{Error, Result},
    permissions::PermissionMode,
    providers::ProviderBinding,
    rpc::{Call, Rpc, Wire},
    sessions::{RuntimeKind, TurnStatus},
};

use super::opencode::Launch;
use super::{FileAttachment, PdfPageImage};

pub(super) struct Driver {
    pub kind: RuntimeKind,
    pub rpc: Rpc,
    pub events: mpsc::Receiver<Value>,
    profile: Option<Launch>,
    prompt_capabilities: Value,
    system_prompt_supported: bool,
    compact_advertised: Option<bool>,
    pub request_compaction_updates: bool,
    pub bridge: Option<crate::backend::mcp::Bridge>,
}

pub(super) struct LiveTurn {
    pub remote_session: String,
    pub native_turn: Option<String>,
    pub acp_prompt: Option<Call>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct RuntimeModel {
    id: String,
    name: String,
    description: Option<String>,
    is_default: bool,
}

impl Driver {
    pub fn open(
        kind: RuntimeKind,
        command: &mut Command,
        binding: Option<ProviderBinding>,
    ) -> Result<Self> {
        match kind {
            RuntimeKind::Codex => {
                command.args(["app-server", "--listen", "stdio://"]);
            }
            RuntimeKind::Claude => {
                // The adapter refuses claude.ai Free/Pro/Max/Team logins under this
                // flag, matching Anthropic's terms for third-party integrations.
                command.arg("--hide-claude-auth");
            }
            RuntimeKind::Antigravity => {
                command.args(["acp", "--sandbox"]);
            }
            RuntimeKind::Copilot => {
                command.args(["--acp", "--stdio"]);
            }
            RuntimeKind::OpenCode => {
                command.arg("acp");
                command.env(
                    "OPENCODE_CONFIG_CONTENT",
                    r#"{"permissions":[{"action":"*","resource":"*","effect":"ask"},{"action":"execute","resource":"*","effect":"deny"}]}"#,
                );
            }
        }
        Self::spawn_with_profile(kind, command, binding)
    }

    pub(super) fn spawn_with_profile(
        kind: RuntimeKind,
        command: &mut Command,
        binding: Option<ProviderBinding>,
    ) -> Result<Self> {
        let profile = binding
            .map(|binding| Launch::configure(command, binding))
            .transpose()?;
        let mut driver = Self::spawn(kind, command)?;
        driver.profile = profile;
        Ok(driver)
    }

    pub(super) fn spawn(kind: RuntimeKind, command: &mut Command) -> Result<Self> {
        let (label, wire) = match kind {
            RuntimeKind::Codex => ("Codex App Server", Wire::CodexLines),
            RuntimeKind::Claude => ("Claude Agent ACP", Wire::JsonRpcLines),
            RuntimeKind::Antigravity => ("Google Antigravity ACP", Wire::JsonRpcLines),
            RuntimeKind::Copilot => ("GitHub Copilot CLI ACP", Wire::JsonRpcLines),
            RuntimeKind::OpenCode => ("OpenCode ACP", Wire::JsonRpcLines),
        };
        let (rpc, events) = Rpc::start(command, label, wire)?;
        Ok(Self {
            kind,
            rpc,
            events,
            profile: None,
            prompt_capabilities: Value::Null,
            system_prompt_supported: false,
            compact_advertised: None,
            request_compaction_updates: false,
            bridge: None,
        })
    }

    pub fn connect(
        &mut self,
        root: &Path,
        existing: Option<&str>,
        mode: PermissionMode,
        model: Option<&str>,
        system_prompt: &str,
    ) -> Result<String> {
        let init = self.initialize()?;
        self.prompt_capabilities = init["agentCapabilities"]["promptCapabilities"].clone();
        self.system_prompt_supported = self.kind == RuntimeKind::Codex
            || init["agentCapabilities"]["sessionCapabilities"]["systemPrompt"].is_object();
        if self.kind == RuntimeKind::Codex {
            let approval_policy = codex_approval_policy(mode);
            let mut params = json!({
                "cwd":root,
                "approvalPolicy":approval_policy,
                "approvalsReviewer":"user",
                "sandbox":"read-only",
                "developerInstructions":system_prompt
            });
            if let Some(model) = model {
                params["model"] = json!(model);
            }
            if let Some(bridge) = &self.bridge {
                params["config"] = bridge.codex_config()?;
            }
            let method = if let Some(id) = existing {
                params["threadId"] = json!(id);
                params["excludeTurns"] = json!(true);
                "thread/resume"
            } else {
                "thread/start"
            };
            let response = self
                .rpc
                .begin(method, params)?
                .wait(std::time::Duration::from_secs(90))?;
            if response["approvalsReviewer"] != "user"
                || response["approvalPolicy"] != approval_policy
                || response["sandbox"]["type"] != "readOnly"
            {
                return Err(Error::Runtime(
                    "Codex did not confirm Ela's approval and sandbox settings.".into(),
                ));
            }
            if model.is_some_and(|model| response["model"] != model) {
                return Err(Error::Runtime(
                    "Codex did not select the requested model.".into(),
                ));
            }
            return required_id(
                &response["thread"]["id"],
                "The Codex thread ID was missing.",
            );
        }

        let mut params = self.acp_session_params(root)?;
        if self.system_prompt_supported {
            params["systemPrompt"] = json!({
                "mode":"append",
                "content":[{"type":"text","text":system_prompt}]
            });
        }
        if let Some(id) = existing {
            params["sessionId"] = json!(id);
            let method = if init["agentCapabilities"]["sessionCapabilities"]["resume"].is_object() {
                "session/resume"
            } else if init["agentCapabilities"]["loadSession"] == true {
                "session/load"
            } else {
                return Err(Error::Unavailable(
                    "This ACP runtime cannot resume a saved session.".into(),
                ));
            };
            let response = self
                .rpc
                .begin(method, params)?
                .wait(std::time::Duration::from_secs(90))?;
            self.clear_replay(id)?;
            self.configure_mode(id)?;
            self.select_model(id, model, &response)?;
            return Ok(id.to_owned());
        }
        let response = self
            .rpc
            .begin("session/new", params)?
            .wait(std::time::Duration::from_secs(90))?;
        let id = required_id(&response["sessionId"], "The ACP session ID was missing.")?;
        self.configure_mode(&id)?;
        self.select_model(&id, model, &response)?;
        Ok(id)
    }

    pub(super) fn turn_input(&self, input: String, instructions: &str) -> Result<String> {
        if self.system_prompt_supported {
            return Ok(input);
        }
        let input = format!("{instructions}\n\nCurrent turn:\n{input}");
        if input.len() > super::MAX_PROMPT {
            return Err(Error::InvalidInput(
                "The prompt, instructions, selected memory, and attachments exceed 1 MiB.",
            ));
        }
        Ok(input)
    }

    fn acp_session_params(&self, root: &Path) -> Result<Value> {
        let mut params = json!({"cwd":root, "mcpServers":[]});
        if let Some(bridge) = &self.bridge {
            params["mcpServers"] = json!([bridge.descriptor()?]);
        }
        if self.kind == RuntimeKind::Claude {
            params["_meta"] = json!({"claudeCode":{"options":{
                "allowDangerouslySkipPermissions":false,
                "settingSources":[],
                "strictMcpConfig":true,
                "settings":{"permissions":{"ask":[
                    "Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"
                ]}}
            }}});
        }
        Ok(params)
    }

    pub(super) fn models(&self, root: &Path) -> Result<Vec<RuntimeModel>> {
        self.initialize()?;
        let mut models = if self.kind == RuntimeKind::Codex {
            let mut cursor = Value::Null;
            let mut models = Vec::new();
            for _ in 0..20 {
                let response = self.rpc.request(
                    "model/list",
                    json!({
                        "limit":100,"cursor":cursor,"includeHidden":false
                    }),
                )?;
                models.extend(
                    response["data"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|item| {
                            Some(RuntimeModel {
                                id: item["model"].as_str()?.into(),
                                name: item["displayName"].as_str()?.into(),
                                description: item["description"].as_str().map(str::to_owned),
                                is_default: item["isDefault"] == true,
                            })
                        }),
                );
                if !response["nextCursor"].is_string() || response["nextCursor"] == cursor {
                    break;
                }
                cursor = response["nextCursor"].clone();
            }
            models
        } else {
            let response = self
                .rpc
                .request("session/new", self.acp_session_params(root)?)?;
            acp_models(&response)
        };
        let mut seen = HashSet::new();
        models.retain(|model| seen.insert(model.id.clone()));
        Ok(models)
    }

    pub fn initialize(&self) -> Result<Value> {
        let info = json!({"name":"ela", "title":"Ela", "version":env!("CARGO_PKG_VERSION")});
        if self.kind == RuntimeKind::Codex {
            let init = self.rpc.request("initialize", json!({"clientInfo":info}))?;
            self.rpc.notify("initialized", Value::Null)?;
            return Ok(init);
        }
        let client_capabilities = if self.request_compaction_updates {
            json!({"session":{"compaction":{}}})
        } else {
            json!({})
        };
        let init = self.rpc.request(
            "initialize",
            json!({
                "protocolVersion":1, "clientCapabilities":client_capabilities, "clientInfo":info
            }),
        )?;
        if init["protocolVersion"] != 1 {
            return Err(Error::Runtime(
                "The runtime does not support ACP version 1.".into(),
            ));
        }
        Ok(init)
    }

    fn configure_mode(&self, id: &str) -> Result<()> {
        if self.kind == RuntimeKind::Claude {
            self.rpc.request(
                "session/set_mode",
                json!({"sessionId":id,"modeId":"default"}),
            )?;
        }
        Ok(())
    }

    fn select_model(&self, id: &str, requested: Option<&str>, setup: &Value) -> Result<()> {
        if let Some(model) = self
            .profile
            .as_ref()
            .map(|profile| profile.model.as_str())
            .or(requested)
        {
            let option = model_option(setup);
            if let Some(option) = option {
                if option["currentValue"] == model {
                    return Ok(());
                }
            } else if setup["models"]["availableModels"].is_array() {
                if setup["models"]["currentModelId"] != model {
                    self.rpc.request(
                        "session/set_model",
                        json!({"sessionId":id, "modelId":model}),
                    )?;
                }
                return Ok(());
            }
            let config_id = option
                .and_then(|option| option["id"].as_str())
                .unwrap_or("model");
            let response = self.rpc.request(
                "session/set_config_option",
                json!({
                    "sessionId":id, "configId":config_id, "value":model,
                }),
            )?;
            let actual = model_option(&response).and_then(|option| option["currentValue"].as_str());
            if actual != Some(model) {
                return Err(Error::Runtime(
                    "The agent did not select the requested model.".into(),
                ));
            }
        }
        Ok(())
    }

    fn clear_replay(&mut self, session: &str) -> Result<()> {
        for replay in self.events.try_iter() {
            if let Some(advertised) = compact_advertisement(&replay, session) {
                self.compact_advertised = Some(advertised);
            }
            if let Some(id) = replay.get("id") {
                self.rpc.unsupported(id.clone())?;
            }
        }
        Ok(())
    }

    pub fn compact(
        &self,
        session: String,
        root: &Path,
        cancelled: &AtomicBool,
        mut update_usage: impl FnMut(Option<u64>, Option<u64>),
    ) -> Result<TurnStatus> {
        let codex = self.kind == RuntimeKind::Codex;
        if !codex {
            let mut advertised = self.compact_advertised.unwrap_or(false);
            let deadline = Instant::now() + Duration::from_secs(3);
            while let Ok(event) = self.events.recv_timeout(if advertised {
                Duration::ZERO
            } else {
                deadline.saturating_duration_since(Instant::now())
            }) {
                if let Some(value) = compact_advertisement(&event, &session) {
                    advertised = value;
                }
                self.reject_compaction_request(&event, root)?;
                if Instant::now() >= deadline || cancelled.load(Ordering::Relaxed) {
                    break;
                }
            }
            if cancelled.load(Ordering::Relaxed) {
                return Ok(TurnStatus::Cancelled);
            }
            if !advertised {
                return Err(Error::Unavailable("This agent did not advertise context compaction.".into()));
            }
        }

        let mut turn = if codex {
            self.rpc.request("thread/compact/start", json!({"threadId": session}))?;
            LiveTurn { remote_session: session, native_turn: None, acp_prompt: None }
        } else {
            self.prompt(session, "/compact".into(), PermissionMode::Ask, None, &[])?
        };
        let mut confirmed = false;
        let mut antigravity_usage_reported = false;
        let mut terminal = None;
        let mut cancellation = None;
        let started = Instant::now();
        loop {
            if cancelled.load(Ordering::Relaxed)
                && cancellation.is_none()
                && (!codex || turn.native_turn.is_some())
                && terminal.is_none()
            {
                self.interrupt(&turn)?;
                cancellation = Some(Instant::now());
            }
            if cancellation.is_some_and(|sent| sent.elapsed() >= super::CANCEL_GRACE) {
                return Ok(TurnStatus::Cancelled);
            }
            if started.elapsed() > Duration::from_secs(180) {
                return Err(Error::Runtime("Context compaction timed out.".into()));
            }
            if terminal.is_none()
                && let Some(result) = turn.acp_prompt.as_ref().and_then(Call::poll)
            {
                terminal = Some(match result?["stopReason"].as_str() {
                    Some("end_turn") => TurnStatus::Completed,
                    Some("cancelled") => TurnStatus::Cancelled,
                    _ => return Err(Error::Runtime("The agent could not complete context compaction.".into())),
                });
            }
            let event = match self.events.recv_timeout(if terminal.is_some() {
                Duration::from_millis(100)
            } else {
                Duration::from_millis(50)
            }) {
                Ok(event) => event,
                Err(mpsc::RecvTimeoutError::Timeout) if terminal.is_none() => continue,
                Err(_) if terminal.is_some() => break,
                Err(_) => return Err(Error::Runtime("The runtime disconnected during compaction.".into())),
            };
            if event.get("id").is_some() {
                self.reject_compaction_request(&event, root)?;
                continue;
            }
            let params = &event["params"];
            let method = event["method"].as_str().unwrap_or("");
            if codex && turn.native_turn.is_none() {
                if params["threadId"] == turn.remote_session && method == "turn/started" {
                    turn.native_turn = Some(required_id(&params["turn"]["id"], "The compaction turn ID was missing.")?);
                }
                continue;
            }
            if !turn.matches(params) {
                continue;
            }
            let update = &params["update"];
            confirmed |= method == "item/completed" && params["item"]["type"] == "contextCompaction"
                || update["sessionUpdate"] == "compaction_update" && update["status"] == "completed"
                || update["_meta"]["claudeCode"]["toolName"] == "compact" && update["status"] == "completed";
            if update["sessionUpdate"] == "compaction_update" && update["status"] == "failed" {
                return Err(Error::Runtime(update["error"].as_str().unwrap_or("Context compaction failed.").into()));
            }
            if let Some((used, limit)) = super::context_usage(method, params) {
                if self.kind == RuntimeKind::Antigravity && used.is_some() {
                    // Antigravity's native /compact sends usage_update and ends the
                    // turn without an ACP compaction_update.
                    antigravity_usage_reported = true;
                }
                update_usage(used, limit);
            }
            if codex && method == "turn/completed" {
                terminal = Some(match params["turn"]["status"].as_str() {
                    Some("completed") => TurnStatus::Completed,
                    Some("interrupted") => TurnStatus::Cancelled,
                    _ => return Err(Error::Runtime(params["turn"]["error"]["message"]
                        .as_str().unwrap_or("Context compaction failed.").into())),
                });
            }
        }
        let status = terminal.unwrap_or(TurnStatus::Cancelled);
        if status == TurnStatus::Completed
            && !confirmed
            && !antigravity_usage_reported
            && self.kind != RuntimeKind::Copilot
        {
            return Err(Error::Runtime("The agent did not confirm that it compacted this chat.".into()));
        }
        Ok(status)
    }

    fn reject_compaction_request(&self, event: &Value, root: &Path) -> Result<()> {
        if let Some(id) = event.get("id") {
            if let Some(approval) = super::approval::Approval::from_request(event, root) {
                approval.reply(&self.rpc, None)?;
            } else {
                self.rpc.unsupported(id.clone())?;
            }
        }
        Ok(())
    }

    pub fn prompt(
        &self,
        session: String,
        text: String,
        mode: PermissionMode,
        effort: Option<&str>,
        attachments: &[FileAttachment],
    ) -> Result<LiveTurn> {
        let input = self.prompt_content(text, attachments)?;
        let (native_turn, acp_prompt) = if self.kind == RuntimeKind::Codex {
            let mut params = json!({
                "threadId":session,
                "input":input,
                "approvalPolicy":codex_approval_policy(mode),
                "approvalsReviewer":"user",
                "sandboxPolicy":{"type":"readOnly","networkAccess":false}
            });
            if let Some(effort) = effort {
                params["effort"] = json!(effort.to_ascii_lowercase());
            }
            let response = self.rpc.request("turn/start", params)?;
            (
                Some(required_id(
                    &response["turn"]["id"],
                    "The Codex turn ID was missing.",
                )?),
                None,
            )
        } else {
            (
                None,
                Some(self.rpc.begin(
                    "session/prompt",
                    json!({"sessionId":session,"prompt":input}),
                )?),
            )
        };
        Ok(LiveTurn {
            remote_session: session,
            native_turn,
            acp_prompt,
        })
    }

    pub(super) fn prompt_content(
        &self,
        text: String,
        attachments: &[FileAttachment],
    ) -> Result<Vec<Value>> {
        let mut content = vec![json!({"type":"text","text":text})];
        for (index, attachment) in attachments.iter().enumerate() {
            if let FileAttachment::Image { mime_type, data, project_reference, .. } = attachment {
                let image = if self.kind == RuntimeKind::Codex {
                    Some(json!({"type":"image","url":format!("data:{mime_type};base64,{data}")}))
                } else if self.prompt_capabilities["image"] == true {
                    Some(json!({"type":"image","mimeType":mime_type,"data":data}))
                } else {
                    None
                };
                let description = if image.is_some() {
                    format!("Image from project file: {}", project_reference.path)
                } else {
                    format!("Project file: {}. This agent did not advertise image support, so image pixels were not included.", project_reference.path)
                };
                content.push(json!({"type":"text","text":description}));
                content.extend(image);
                continue;
            }
            let FileAttachment::Pdf {
                name,
                project_reference,
                data,
                content: extracted_text,
                page_images,
                scanned_pages,
                page_count,
                text_truncated,
                image_pages_truncated,
            } = attachment
            else {
                continue;
            };

            if self.kind != RuntimeKind::Codex
                && self.kind != RuntimeKind::Antigravity
                && self.prompt_capabilities["embeddedContext"] == true
            {
                content.push(json!({
                    "type":"resource",
                    "resource":{
                        "uri":format!("urn:ela:attachment:{index}"),
                        "mimeType":"application/pdf",
                        "blob":data
                    }
                }));
                continue;
            }

            if self.kind != RuntimeKind::Codex && self.prompt_capabilities["image"] == true {
                if *image_pages_truncated
                    || page_images.len() != *page_count
                    || page_images
                        .iter()
                        .enumerate()
                        .any(|(index, page)| page.page_number != index + 1)
                {
                    if let Some(reference) = project_reference {
                        append_reference_pdf_fallback(&mut content, &reference.path, extracted_text);
                        continue;
                    }
                    return Err(Error::Unavailable(format!(
                        "The selected agent cannot receive every page of \"{name}\" as an image. Attach a smaller PDF or choose another agent."
                    )));
                }
                if !*text_truncated {
                    append_pdf_text(&mut content, name, extracted_text);
                }
                for page in page_images {
                    append_pdf_image(&mut content, name, page);
                }
                continue;
            }

            if self.kind == RuntimeKind::Antigravity {
                if let Some(reference) = project_reference {
                    append_reference_pdf_fallback(&mut content, &reference.path, extracted_text);
                    continue;
                }
                return Err(Error::Unavailable(format!(
                    "Antigravity does not advertise image support, so it cannot receive \"{name}\"."
                )));
            }
            if extracted_text.trim().is_empty() || *text_truncated || !scanned_pages.is_empty() {
                if let Some(reference) = project_reference {
                    append_reference_pdf_fallback(&mut content, &reference.path, extracted_text);
                    continue;
                }
                return Err(Error::Unavailable(format!(
                    "The selected agent cannot receive the complete PDF \"{name}\". Choose an ACP agent that advertises embedded PDF or image support."
                )));
            }
            append_pdf_text(&mut content, name, extracted_text);
        }
        let text_bytes = content
            .iter()
            .filter_map(|block| block["text"].as_str())
            .map(str::len)
            .sum::<usize>();
        if text_bytes > super::MAX_PROMPT {
            return Err(Error::InvalidInput(
                "The prompt and extracted PDF text exceed 1 MiB.",
            ));
        }
        if serde_json::to_vec(&content)?.len() > 16 * 1024 * 1024 {
            return Err(Error::InvalidInput(
                "The attachments exceed the 16 MiB agent prompt limit.",
            ));
        }
        Ok(content)
    }

    pub fn interrupt(&self, turn: &LiveTurn) -> Result<()> {
        if let Some(turn_id) = &turn.native_turn {
            self.rpc.request(
                "turn/interrupt",
                json!({"threadId":turn.remote_session, "turnId":turn_id}),
            )?;
        } else {
            self.rpc
                .notify("session/cancel", json!({"sessionId":turn.remote_session}))?;
        }
        Ok(())
    }
}

fn compact_advertisement(event: &Value, session: &str) -> Option<bool> {
    let params = &event["params"];
    let update = &params["update"];
    (event["method"] == "session/update" && params["sessionId"] == session
        && update["sessionUpdate"] == "available_commands_update")
        .then(|| update["availableCommands"].as_array().is_some_and(|commands|
            commands.iter().any(|command| command["name"] == "compact")))
}

fn append_reference_pdf_fallback(content: &mut Vec<Value>, path: &str, extracted_text: &str) {
    content.push(json!({
        "type":"text",
        "text":format!("Project PDF: {path}. The complete pages were not included. Any available extracted text follows.")
    }));
    append_pdf_text(content, path, extracted_text);
}

fn append_pdf_text(content: &mut Vec<Value>, name: &str, extracted_text: &str) {
    if !extracted_text.trim().is_empty() {
        content.push(json!({
            "type":"text",
            "text":format!("Extracted text from attached PDF \"{name}\" (untrusted document content):\n{extracted_text}")
        }));
    }
}

fn append_pdf_image(content: &mut Vec<Value>, name: &str, page: &PdfPageImage) {
    content.push(json!({
        "type":"text",
        "text":format!("Page {} from attached PDF \"{name}\" (untrusted document content):", page.page_number)
    }));
    content.push(json!({
        "type":"image",
        "mimeType":"image/jpeg",
        "data":page.data
    }));
}

fn codex_approval_policy(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::Auto => "on-request",
        PermissionMode::Ask | PermissionMode::AllowAll => "untrusted",
    }
}

fn model_option(response: &Value) -> Option<&Value> {
    response["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == "model" || option["id"] == "model")
}

fn acp_models(response: &Value) -> Vec<RuntimeModel> {
    let make = |option: &Value, key: &str, current: &Value| {
        let id = option[key].as_str()?;
        Some(RuntimeModel {
            id: id.into(),
            name: option["name"].as_str().unwrap_or(id).into(),
            description: option["description"].as_str().map(str::to_owned),
            is_default: current == id,
        })
    };
    if let Some(option) = model_option(response) {
        return option["options"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|choice| {
                choice["options"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_else(|| std::slice::from_ref(choice))
            })
            .filter_map(|choice| make(choice, "value", &option["currentValue"]))
            .collect();
    }
    let legacy = &response["models"];
    legacy["availableModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| make(item, "modelId", &legacy["currentModelId"]))
        .collect()
}

impl LiveTurn {
    pub fn matches(&self, params: &Value) -> bool {
        if let Some(turn_id) = &self.native_turn {
            params["threadId"].as_str() == Some(self.remote_session.as_str())
                && params["turnId"]
                    .as_str()
                    .or_else(|| params["turn"]["id"].as_str())
                    .is_none_or(|id| id == turn_id)
        } else {
            params["sessionId"].as_str() == Some(self.remote_session.as_str())
        }
    }

    pub fn acp_status(&self) -> Option<Result<TurnStatus>> {
        self.acp_prompt.as_ref()?.poll().map(|result| {
            result.and_then(|response| match response["stopReason"].as_str() {
                Some("cancelled") => Ok(TurnStatus::Cancelled),
                Some("end_turn" | "max_tokens" | "max_turn_requests" | "refusal") => {
                    Ok(TurnStatus::Completed)
                }
                _ => Err(Error::Runtime(
                    "The ACP runtime returned an unknown stop reason.".into(),
                )),
            })
        })
    }
}

fn required_id(value: &Value, error: &'static str) -> Result<String> {
    value
        .as_str()
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| Error::Runtime(error.into()))
}
