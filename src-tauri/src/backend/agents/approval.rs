use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::backend::rpc::Rpc;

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
}

enum Kind {
    Codex {
        may_accept: bool,
    },
    Acp {
        allow: Option<String>,
        reject: Option<String>,
    },
}

impl Approval {
    pub fn from_request(message: &Value, root: &Path) -> Option<Self> {
        let method = message["method"].as_str()?;
        let details = &message["params"];
        let remote_id = message.get("id")?.clone();
        let kind = match method {
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                let may_accept = !details["availableDecisions"].is_array()
                    || details["availableDecisions"]
                        .as_array()
                        .is_some_and(|options| options.iter().any(|option| option == "accept"));
                let scoped = ["cwd", "grantRoot"].iter().all(|key| {
                    details[*key].as_str().is_none_or(|path| {
                        dunce::canonicalize(path).is_ok_and(|path| path.starts_with(root))
                    })
                });
                Kind::Codex {
                    may_accept: may_accept && scoped,
                }
            }
            "session/request_permission" => Kind::Acp {
                allow: option(details, "allow_once"),
                reject: option(details, "reject_once"),
            },
            _ => return None,
        };
        Some(Self {
            public_id: Uuid::new_v4(),
            method: method.into(),
            details: details.clone(),
            remote_id,
            kind,
        })
    }

    pub fn can_allow(&self) -> bool {
        match &self.kind {
            Kind::Codex { may_accept } => *may_accept,
            Kind::Acp { allow, .. } => allow.is_some(),
        }
    }

    pub fn matches(&self, remote_id: &Value) -> bool {
        &self.remote_id == remote_id
    }

    pub fn reply(
        &self,
        rpc: &Rpc,
        decision: Option<Decision>,
    ) -> crate::backend::error::Result<()> {
        let result = match &self.kind {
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
