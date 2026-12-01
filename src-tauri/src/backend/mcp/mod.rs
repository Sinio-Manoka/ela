mod bridge;
mod client;
mod gateway;
#[cfg(test)]
mod tests;
mod vault;

use std::{path::Path, sync::Arc};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    code_graph::CodeGraphs,
    credentials::{CredentialVault, SystemVault},
    error::{Error, Result},
    store::Store,
};

pub(super) use bridge::Bridge;
pub(crate) use bridge::relay_stdio;
pub(super) use gateway::ToolEvent;

pub(super) const WORKSPACE_TOOLS_ID: &str = "workspace_tools";
pub(super) const WORKSPACE_TOOLS_NAME: &str = "Workspace tools";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Transport {
    Stdio {
        command: String,
        args: Vec<String>,
        env_vars: Vec<String>,
    },
    Http {
        url: String,
        client_id: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    pub name: String,
    pub enabled: bool,
    pub transport: Transport,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Server {
    pub id: Uuid,
    pub revision: Uuid,
    #[serde(flatten)]
    pub settings: Settings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    #[serde(flatten)]
    pub server: Server,
    pub authenticated: bool,
}

#[derive(Clone)]
pub(super) struct Hub {
    store: Store,
    vault: Arc<dyn CredentialVault>,
    pub(super) code_graphs: CodeGraphs,
    inner: Arc<client::Connections>,
}

impl Hub {
    pub fn new(store: Store) -> Self {
        let code_graphs = CodeGraphs::new(store.directory());
        Self {
            store,
            code_graphs,
            vault: Arc::new(vault::Vault(Arc::new(SystemVault))),
            inner: Arc::default(),
        }
    }

    pub fn list(&self) -> Result<Vec<View>> {
        let servers = self.store.read(|data| Ok(data.mcp_servers.clone()))?;
        servers
            .into_iter()
            .map(|server| {
                Ok(View {
                    authenticated: self.vault.has_key(server.id)?,
                    server,
                })
            })
            .collect()
    }

    pub fn save(&self, id: Option<Uuid>, mut settings: Settings) -> Result<Server> {
        settings.name = settings.name.trim().to_owned();
        validate(&settings)?;
        let id = id.unwrap_or_else(Uuid::new_v4);
        let server = Server {
            id,
            revision: Uuid::new_v4(),
            settings,
        };
        self.store.update(|data| {
            let old = data.mcp_servers.iter().find(|s| s.id == id);
            if old.is_none() && data.mcp_servers.len() >= 32 {
                return Err(Error::InvalidInput("You can configure up to 32 MCP servers."));
            }
            if old.is_some_and(|s| s.settings.transport != server.settings.transport) {
                self.vault.remove_key(id)?;
            }
            data.mcp_servers.retain(|s| s.id != id);
            data.mcp_servers.push(server.clone());
            Ok(())
        })?;
        self.invalidate(id);
        Ok(server)
    }

    pub fn remove(&self, id: Uuid) -> Result<()> {
        self.store.update(|data| {
            if !data.mcp_servers.iter().any(|server| server.id == id) {
                return Err(Error::NotFound("MCP server not found."));
            }
            self.vault.remove_key(id)?;
            data.mcp_servers.retain(|server| server.id != id);
            Ok(())
        })?;
        self.invalidate(id);
        Ok(())
    }

    fn server(&self, id: Uuid) -> Result<Server> {
        self.store.read(|data| {
            data.mcp_servers
                .iter()
                .find(|s| s.id == id)
                .cloned()
                .ok_or(Error::NotFound("MCP server not found."))
        })
    }

    fn current(&self, server: &Server) -> Result<()> {
        let current = self.server(server.id)?;
        if !current.settings.enabled || current.revision != server.revision {
            return Err(Error::Conflict(
                "This MCP server changed or was disabled. Start a new turn.",
            ));
        }
        Ok(())
    }
}

fn validate(settings: &Settings) -> Result<()> {
    if settings.name.is_empty()
        || settings.name.len() > 80
        || settings.name.chars().any(char::is_control)
    {
        return Err(Error::InvalidInput(
            "Enter an MCP server name of 1 to 80 bytes.",
        ));
    }
    match &settings.transport {
        Transport::Stdio {
            command,
            args,
            env_vars,
        } => {
            if command.len() > 4096
                || command.contains('\0')
                || !Path::new(command).is_absolute()
                || !Path::new(command).is_file()
            {
                return Err(Error::InvalidInput(
                    "Choose an existing, absolute MCP executable path.",
                ));
            }
            if args.len() > 64
                || args.iter().any(|a| a.len() > 4096 || a.contains('\0'))
                || env_vars.len() > 32
                || env_vars.iter().any(|name| {
                    name.is_empty()
                        || name.len() > 128
                        || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                })
            {
                return Err(Error::InvalidInput(
                    "Invalid MCP arguments or environment variable names.",
                ));
            }
            #[cfg(windows)]
            if !Path::new(command)
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
            {
                return Err(Error::InvalidInput(
                    "Use an .exe file, such as node.exe, with script paths as arguments.",
                ));
            }
        }
        Transport::Http { url, client_id } => {
            let parsed = url::Url::parse(url)
                .map_err(|_| Error::InvalidInput("Enter a valid MCP server URL."))?;
            let loopback = parsed
                .host_str()
                .is_some_and(|host| matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1"));
            if !(parsed.scheme() == "https" || parsed.scheme() == "http" && loopback)
                || parsed.host_str().is_none()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.query().is_some()
                || parsed.fragment().is_some()
                || url.len() > 4096
            {
                return Err(Error::InvalidInput(
                    "Use HTTPS (or loopback HTTP), without credentials, query parameters, or fragments.",
                ));
            }
            if client_id.as_ref().is_some_and(|id| {
                id.is_empty() || id.len() > 512 || id.chars().any(char::is_control)
            }) {
                return Err(Error::InvalidInput("Invalid OAuth client ID."));
            }
        }
    }
    Ok(())
}
