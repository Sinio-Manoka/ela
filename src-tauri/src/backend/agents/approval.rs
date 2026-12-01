use std::{fs, io::ErrorKind, path::Path};

use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::backend::{
    files,
    mcp::{WORKSPACE_TOOLS_ID, WORKSPACE_TOOLS_NAME},
    permissions::{PermissionRequest, ToolCategory},
    rpc::Rpc,
    sessions::RuntimeKind,
};

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) enum Decision {
    AllowOnce,
    Deny,
}

pub(super) struct Approval {
    pub public_id: Uuid,
    pub method: String,
    pub details: Value,
    remote_id: Value,
    kind: Kind,
    request: PermissionRequest,
}

enum Kind {
    CodexMcp,
    LocalMcp {
        reply: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<bool>>>,
    },
    Codex {
        may_accept: bool,
    },
    Acp {
        allow: Option<String>,
        reject: Option<String>,
    },
}

impl Approval {
    pub fn from_bridge_request(
        message: &Value,
        runtime: RuntimeKind,
        bridge: &crate::backend::mcp::Bridge,
    ) -> Option<Self> {
        let details = &message["params"];
        let (name, arguments, kind) = match (runtime, message["method"].as_str()?) {
            (RuntimeKind::Codex, "mcpServer/elicitation/request")
                if details["serverName"] == WORKSPACE_TOOLS_ID
                    && details["mode"] == "form"
                    && details["_meta"]["codex_approval_kind"] == "mcp_tool_call"
                    && details["requestedSchema"] == json!({"type":"object","properties":{}}) =>
            {
                (
                    details["_meta"]["tool_name"].as_str()?,
                    details["_meta"]["tool_params"].clone(),
                    Kind::CodexMcp,
                )
            }
            (_, "session/request_permission") => {
                let call = &details["toolCall"];
                let name = match runtime {
                    RuntimeKind::Claude
                        if call["_meta"]["claudeCode"]["mcpServer"]["name"] == WORKSPACE_TOOLS_ID =>
                    {
                        call["_meta"]["claudeCode"]["toolName"]
                            .as_str()?
                            .strip_prefix("mcp__")?
                            .strip_prefix(WORKSPACE_TOOLS_ID)?
                            .strip_prefix("__")?
                    }
                    RuntimeKind::OpenCode
                        if call["kind"] == "other"
                            && call["locations"]
                                .as_array()
                                .is_none_or(|locations| locations.is_empty()) =>
                    {
                        call["name"].as_str()?.strip_prefix(WORKSPACE_TOOLS_ID)?.strip_prefix('_')?
                    }
                    // This adapter reports the exact tool name in title, not a separate name field.
                    // Require its "other" kind and an exact name actually advertised by our bridge.
                    RuntimeKind::Copilot
                        if call["kind"] == "other"
                            && call["locations"]
                                .as_array()
                                .is_none_or(|locations| locations.is_empty()) =>
                    {
                        call["title"].as_str()?
                    }
                    _ => return None,
                };
                let allow = option(details, "allow_once")?;
                let reject = option(details, "reject_once");
                (
                    name,
                    call["rawInput"].clone(),
                    Kind::Acp {
                        allow: Some(allow),
                        reject,
                    },
                )
            }
            _ => return None,
        };
        if !bridge.advertises(name) || !arguments.is_object() {
            return None;
        }
        Some(Self {
            public_id: Uuid::new_v4(),
            method: "ela/mcp/nativeApproval".into(),
            details: json!({"toolCall":{"title":format!("{WORKSPACE_TOOLS_NAME} / {name}"),"kind":"mcp","rawInput":arguments}}),
            remote_id: message.get("id")?.clone(),
            kind,
            request: PermissionRequest {
                tool: ToolCategory::Mcp,
                // Preserve the stored permission targets when the runtime server name changes.
                targets: vec![format!("mcp:ela:{name}")],
                can_allow: true,
            },
        })
    }

    pub fn is_bridge_permission(&self) -> bool {
        self.method == "ela/mcp/nativeApproval"
    }

    pub fn is_code_graph_bridge(&self) -> bool {
        self.is_bridge_permission() && self.request.targets == ["mcp:ela:search_code_graph"]
    }

    pub fn is_knowledge_edit(&self) -> bool {
        self.request.targets == ["mcp:ela:edit_knowledge"]
            && matches!(
                self.method.as_str(),
                "ela/mcp/nativeApproval" | "ela/mcp/requestApproval"
            )
    }

    pub fn mcp(
        id: Uuid,
        title: String,
        target: String,
        arguments: Value,
        reply: tokio::sync::oneshot::Sender<bool>,
    ) -> Self {
        Self {
            public_id: id,
            method: "ela/mcp/requestApproval".into(),
            details: json!({"knowledgeEdit":target == "mcp:ela:edit_knowledge","toolCall":{"title":title,"kind":"mcp","rawInput":arguments}}),
            remote_id: Value::Null,
            kind: Kind::LocalMcp {
                reply: std::sync::Mutex::new(Some(reply)),
            },
            request: PermissionRequest {
                tool: ToolCategory::Mcp,
                targets: vec![target],
                can_allow: true,
            },
        }
    }

    pub fn from_request(message: &Value, root: &Path) -> Option<Self> {
        let method = message["method"].as_str()?;
        let details = &message["params"];
        let remote_id = message.get("id")?.clone();
        let tool = match method {
            "item/commandExecution/requestApproval"
                if details["networkApprovalContext"].is_object() =>
            {
                ToolCategory::Web
            }
            "item/commandExecution/requestApproval" => ToolCategory::Command,
            "item/fileChange/requestApproval" => ToolCategory::FileWrite,
            "session/request_permission" => classify_acp_tool(details),
            _ => return None,
        };
        let paths = match tool {
            ToolCategory::FileWrite | ToolCategory::FileRead => file_targets(details),
            _ => Vec::new(),
        };
        let scoped_paths = paths
            .iter()
            .map(|path| workspace_file(root, path))
            .collect::<Option<Vec<_>>>();
        let scoped = match tool {
            ToolCategory::FileWrite => !paths.is_empty() && scoped_paths.is_some(),
            ToolCategory::FileRead => scoped_paths.is_some(),
            _ => true,
        };
        let kind = match method {
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                let may_accept = !details["availableDecisions"].is_array()
                    || details["availableDecisions"]
                        .as_array()
                        .is_some_and(|options| options.iter().any(|option| option == "accept"));
                let scoped_root = ["cwd", "grantRoot"].iter().all(|key| {
                    details[*key].as_str().is_none_or(|path| {
                        dunce::canonicalize(path).is_ok_and(|path| path.starts_with(root))
                    })
                });
                Kind::Codex {
                    may_accept: may_accept && scoped && scoped_root,
                }
            }
            "session/request_permission" => Kind::Acp {
                allow: scoped.then(|| option(details, "allow_once")).flatten(),
                reject: option(details, "reject_once"),
            },
            _ => return None,
        };
        let can_allow = match &kind {
            Kind::CodexMcp => true,
            Kind::LocalMcp { .. } => true,
            Kind::Codex { may_accept } => *may_accept,
            Kind::Acp { allow, .. } => allow.is_some(),
        };
        let targets = match tool {
            ToolCategory::FileWrite | ToolCategory::FileRead if !paths.is_empty() => {
                scoped_paths.unwrap_or_default()
            }
            _ => extract_target(details).into_iter().collect(),
        };
        Some(Self {
            public_id: Uuid::new_v4(),
            method: method.into(),
            details: details.clone(),
            remote_id,
            kind,
            request: PermissionRequest {
                tool,
                targets,
                can_allow,
            },
        })
    }

    pub fn can_allow(&self) -> bool {
        self.request.can_allow
    }

    pub fn permission_request(&self) -> &PermissionRequest {
        &self.request
    }

    pub fn matches(&self, remote_id: &Value) -> bool {
        &self.remote_id == remote_id
    }

    pub fn reply(
        &self,
        rpc: &Rpc,
        decision: Option<Decision>,
    ) -> crate::backend::error::Result<()> {
        if let Kind::LocalMcp { reply } = &self.kind {
            if let Some(sender) = reply.lock().unwrap().take() {
                let _ = sender.send(matches!(decision, Some(Decision::AllowOnce)));
            }
            return Ok(());
        }
        let result = match &self.kind {
            Kind::CodexMcp => json!({
                "action":match decision {
                    Some(Decision::AllowOnce) => "accept",
                    Some(Decision::Deny) => "decline",
                    None => "cancel",
                },
                "content":if matches!(decision, Some(Decision::AllowOnce)) { json!({}) } else { Value::Null },
                "_meta":null,
            }),
            Kind::LocalMcp { .. } => unreachable!(),
            Kind::Codex { .. } => json!({
                "decision": if decision.is_none() { "cancel" }
                else if matches!(decision, Some(Decision::AllowOnce)) && self.can_allow() { "accept" }
                else { "decline" },
            }),
            Kind::Acp { allow, reject } => {
                let selected = match decision {
                    Some(Decision::AllowOnce) => allow.as_ref(),
                    Some(Decision::Deny) => reject.as_ref(),
                    None => None,
                };
                match selected {
                    Some(id) => json!({"outcome":{"outcome":"selected","optionId":id}}),
                    None => json!({"outcome":{"outcome":"cancelled"}}),
                }
            }
        };
        rpc.respond(self.remote_id.clone(), result)
    }
}

fn option(details: &Value, kind: &str) -> Option<String> {
    details["options"]
        .as_array()?
        .iter()
        .find(|option| option["kind"] == kind)?["optionId"]
        .as_str()
        .map(str::to_owned)
}

fn classify_acp_tool(details: &Value) -> ToolCategory {
    let hint = details["toolCall"]["kind"]
        .as_str()
        .or_else(|| details["toolCall"]["title"].as_str())
        .or_else(|| details["kind"].as_str())
        .or_else(|| details["title"].as_str())
        .unwrap_or("")
        .to_lowercase();
    if hint.contains("execute")
        || hint.contains("bash")
        || hint.contains("command")
        || hint.contains("shell")
    {
        ToolCategory::Command
    } else if hint.contains("edit")
        || hint.contains("write")
        || hint.contains("delete")
        || hint.contains("patch")
        || hint == "move"
    {
        ToolCategory::FileWrite
    } else if hint.contains("read") || hint.contains("search") || hint.contains("list") {
        ToolCategory::FileRead
    } else if hint.contains("fetch") || hint.contains("web") || hint.contains("http") {
        ToolCategory::Web
    } else if hint.contains("mcp") {
        ToolCategory::Mcp
    } else {
        ToolCategory::Any
    }
}

fn file_targets(details: &Value) -> Vec<&str> {
    let mut paths = Vec::new();
    if let Some(changes) = details["changes"].as_array() {
        for change in changes {
            paths.extend(change["path"].as_str());
            paths.extend(change["kind"]["move_path"].as_str());
        }
    }
    let call = &details["toolCall"];
    if let Some(locations) = call["locations"].as_array() {
        paths.extend(
            locations
                .iter()
                .filter_map(|location| location["path"].as_str()),
        );
    }
    for source in [details, &call["rawInput"]] {
        for key in ["path", "filePath", "file_path", "notebook_path"] {
            paths.extend(source[key].as_str());
        }
    }
    paths
}

fn workspace_file(root: &Path, value: &str) -> Option<String> {
    let path = Path::new(value);
    let relative = if path.is_absolute() {
        path.strip_prefix(root).ok()?
    } else {
        path
    };
    if relative.as_os_str().is_empty() || relative == Path::new(".") {
        return Some(".".into());
    }
    files::relative(relative.to_str()?).ok()?;
    let mut existing = root.join(relative);
    loop {
        match fs::symlink_metadata(&existing) {
            Ok(_) => break,
            Err(error) if error.kind() == ErrorKind::NotFound && existing.pop() => {}
            Err(_) => return None,
        }
    }
    let canonical = dunce::canonicalize(&existing).ok()?;
    let parent = canonical.strip_prefix(root).ok()?;
    if !parent.as_os_str().is_empty() {
        files::relative(parent.to_str()?).ok()?;
    }
    let remaining = root.join(relative);
    let target = parent.join(remaining.strip_prefix(&existing).ok()?);
    Some(target.to_str()?.replace('\\', "/"))
}

fn extract_target(details: &Value) -> Option<String> {
    if let Some(host) = details["networkApprovalContext"]["host"].as_str() {
        return Some(host.to_owned());
    }
    if let Some(cmd) = details["command"].as_str() {
        return Some(cmd.to_owned());
    }
    if let Some(arr) = details["command"].as_array() {
        let joined: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
        if !joined.is_empty() {
            return Some(joined.join(" "));
        }
    }
    for key in ["path", "filePath", "file_path", "grantRoot"] {
        if let Some(val) = details[key].as_str() {
            return Some(val.to_owned());
        }
    }
    if let Some(raw) = details["toolCall"]["rawInput"].as_object() {
        for key in ["command", "path", "file_path", "filePath", "url", "query"] {
            if let Some(val) = raw.get(key).and_then(Value::as_str) {
                return Some(val.to_owned());
            }
        }
    }
    details["toolCall"]["title"]
        .as_str()
        .or_else(|| details["title"].as_str())
        .map(str::to_owned)
}
