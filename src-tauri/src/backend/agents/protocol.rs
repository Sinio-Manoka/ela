use std::{collections::HashSet, path::Path, process::Command, sync::mpsc};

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

pub(super) struct Driver {
    pub kind: RuntimeKind,
    pub rpc: Rpc,
    pub events: mpsc::Receiver<Value>,
    profile: Option<Launch>,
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
            RuntimeKind::Claude => {}
            RuntimeKind::Antigravity => {
                command.args(["acp", "--sandbox"]);
            }
            RuntimeKind::Gemini => {
                // Keep the ACP pipes attached to the process we supervise.
                command
                    .args(["--acp", "--approval-mode", "default"])
                    .env("GEMINI_CLI_NO_RELAUNCH", "1");
            }
            RuntimeKind::Copilot => {
                command.args(["--acp", "--stdio"]);
            }
            RuntimeKind::OpenCode => {
                command.arg("acp");
                command.env(
                    "OPENCODE_CONFIG_CONTENT",
                    r#"{"permissions":[{"action":"*","resource":"*","effect":"ask"}]}"#,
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
            RuntimeKind::Gemini => ("Gemini CLI ACP", Wire::JsonRpcLines),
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
        })
    }

    pub fn connect(
        &self,
        root: &Path,
        existing: Option<&str>,
        mode: PermissionMode,
        model: Option<&str>,
        system_prompt: &str,
    ) -> Result<String> {
        let init = self.initialize()?;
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
            let method = if let Some(id) = existing {
                params["threadId"] = json!(id);
                params["excludeTurns"] = json!(true);
                "thread/resume"
            } else {
                "thread/start"
            };
            let response = self.rpc.request(method, params)?;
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

        let mut params = self.acp_session_params(root);
        if init["agentCapabilities"]["sessionCapabilities"]["systemPrompt"].is_object() {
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
            let response = self.rpc.request(method, params)?;
            self.clear_replay()?;
            self.configure_mode(id)?;
            self.select_model(id, model, &response)?;
            return Ok(id.to_owned());
        }
        let response = self.rpc.request("session/new", params)?;
        let id = required_id(&response["sessionId"], "The ACP session ID was missing.")?;
        self.configure_mode(&id)?;
        self.select_model(&id, model, &response)?;
        Ok(id)
    }

    fn acp_session_params(&self, root: &Path) -> Value {
        let mut params = json!({"cwd":root, "mcpServers":[]});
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
        params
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
                .request("session/new", self.acp_session_params(root))?;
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
        let init = self.rpc.request(
            "initialize",
            json!({
                "protocolVersion":1, "clientCapabilities":{}, "clientInfo":info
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

    fn clear_replay(&self) -> Result<()> {
        for replay in self.events.try_iter() {
            if let Some(id) = replay.get("id") {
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
    ) -> Result<LiveTurn> {
        let input = [json!({"type":"text","text":text})];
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
