use std::{
    io,
    net::TcpListener as StdListener,
    sync::{Arc, mpsc},
    time::Duration,
};

use rmcp::ServiceExt;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{Semaphore, watch},
};
use uuid::Uuid;

use super::{
    Hub,
    gateway::{Gateway, ToolEvent},
};
use crate::backend::error::Result;

pub(in crate::backend) struct Bridge {
    advertised: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    #[cfg(test)]
    pub executable: Option<std::path::PathBuf>,
    port: u16,
    token: String,
    stop: watch::Sender<bool>,
    gateway: Gateway,
    pub events: mpsc::Receiver<ToolEvent>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.revoke();
    }
}

impl Hub {
    pub fn bridge(
        &self,
        workspace_id: Option<Uuid>,
        global: bool,
        project: bool,
    ) -> Result<Bridge> {
        let listener = StdListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let (stop, cancelled) = watch::channel(false);
        let (events, receiver) = mpsc::channel();
        let failures = events.clone();
        let gateway = Gateway::new(
            self.clone(),
            workspace_id,
            global,
            project,
            cancelled.clone(),
            events,
        );
        let advertised = gateway.advertised_tools();
        let bridge_gateway = gateway.clone();
        let expected = token.clone();
        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::from_std(listener) {
                Ok(listener) => listener,
                Err(error) => {
                    tracing::error!(?error, "Could not start the turn MCP bridge");
                    let _ = failures.send(ToolEvent::SetupFailed {
                        message: "Could not start the agent's MCP bridge. Try starting a new turn."
                            .into(),
                    });
                    return;
                }
            };
            let slots = Arc::new(Semaphore::new(4));
            let mut cancelled = cancelled;
            loop {
                let accepted = tokio::select! {
                    result = listener.accept() => result,
                    _ = cancelled.changed() => break,
                };
                let (socket, _) = match accepted {
                    Ok(connection) => connection,
                    Err(error) => {
                        tracing::error!(?error, "The turn MCP listener stopped");
                        let _ = failures.send(ToolEvent::SetupFailed {
                            message: "The agent's MCP bridge stopped accepting connections. Start a new turn.".into(),
                        });
                        break;
                    }
                };
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                let token = expected.clone();
                let gateway = gateway.clone();
                let failures = failures.clone();
                let mut ended = cancelled.clone();
                tauri::async_runtime::spawn(async move {
                    let _permit = permit;
                    let session = async {
                        let mut reader = BufReader::new(socket);
                        let mut supplied = Vec::new();
                        let read = tokio::time::timeout(
                            Duration::from_secs(3),
                            (&mut reader).take(66).read_until(b'\n', &mut supplied),
                        )
                        .await;
                        if !matches!(read, Ok(Ok(65)))
                            || supplied.last() != Some(&b'\n')
                            || !same_token(&supplied[..64], token.as_bytes())
                        {
                            return;
                        }
                        if reader.get_mut().write_all(b"OK\n").await.is_err() {
                            return;
                        }
                        let (read, write) = reader.into_inner().into_split();
                        match gateway.serve((read, write)).await {
                            Ok(service) => {
                                let _ = service.waiting().await;
                            }
                            Err(_) => {
                                tracing::warn!("An agent did not complete the workspace tools handshake");
                                let _ = failures.send(ToolEvent::SetupFailed {
                                    message: "The agent could not connect to Workspace tools. Check the runtime version and start a new turn.".into(),
                                });
                            }
                        }
                    };
                    tokio::select! {
                        _ = session => {},
                        _ = ended.changed() => {},
                    }
                });
            }
            gateway.close_knowledge();
        });
        Ok(Bridge {
            #[cfg(test)]
            executable: None,
            port,
            token,
            stop,
            gateway: bridge_gateway,
            events: receiver,
            advertised,
        })
    }
}

fn same_token(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .fold(0u8, |different, (a, b)| different | (a ^ b))
            == 0
}

impl Bridge {
    pub fn advertises(&self, name: &str) -> bool {
        !*self.stop.borrow() && self.advertised.lock().unwrap().contains(name)
    }

    pub fn revoker(&self) -> watch::Sender<bool> {
        self.stop.clone()
    }

    pub fn revoke(&self) {
        let _ = self.stop.send(true);
        self.gateway.close_knowledge();
    }

    pub fn descriptor(&self) -> Result<Value> {
        let command = std::env::current_exe()?;
        #[cfg(test)]
        let command = self.executable.as_ref().unwrap_or(&command);
        Ok(json!({
            "name": super::WORKSPACE_TOOLS_ID,
            "command": command,
            "args": ["--ela-mcp-stdio"],
            "env": [
                {"name":"ELA_MCP_PORT","value":self.port.to_string()},
                {"name":"ELA_MCP_TOKEN","value":self.token},
            ]
        }))
    }

    pub fn codex_config(&self) -> Result<Value> {
        let descriptor = self.descriptor()?;
        Ok(json!({
            "mcp_servers": {
                (super::WORKSPACE_TOOLS_ID): {
                    "command": descriptor["command"],
                    "args": descriptor["args"],
                    "env": {"ELA_MCP_PORT":self.port.to_string(), "ELA_MCP_TOKEN":self.token},
                    "enabled": true,
                    "required": true,
                    "startup_timeout_sec": 90,
                    "tool_timeout_sec": 300,
                }
            }
        }))
    }
}

pub(crate) fn relay_stdio() -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        let port = std::env::var("ELA_MCP_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|port| *port != 0)
            .ok_or_else(|| io::Error::other("Missing MCP bridge port."))?;
        let token = std::env::var("ELA_MCP_TOKEN")
            .map_err(|_| io::Error::other("Missing MCP bridge token."))?;
        if token.len() != 64 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(io::Error::other("Invalid MCP bridge token."));
        }
        let mut socket = TcpStream::connect(("127.0.0.1", port)).await?;
        socket.write_all(format!("{token}\n").as_bytes()).await?;
        let mut ack = [0; 3];
        tokio::time::timeout(Duration::from_secs(3), socket.read_exact(&mut ack))
            .await
            .map_err(|_| io::Error::other("MCP bridge authentication timed out."))??;
        if &ack != b"OK\n" {
            return Err(io::Error::other("MCP bridge authentication failed."));
        }
        let (mut read, mut write) = socket.into_split();
        let mut stdin = tokio::io::stdin();
        let mut stdout = tokio::io::stdout();
        tokio::select! {
            result = tokio::io::copy(&mut stdin, &mut write) => { result?; },
            result = tokio::io::copy(&mut read, &mut stdout) => { result?; },
        }
        Ok(())
    });
    // Tokio stdin can remain blocked after revocation; this dedicated relay must exit anyway.
    runtime.shutdown_background();
    result
}
