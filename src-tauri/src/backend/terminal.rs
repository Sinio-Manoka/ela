use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

use super::{
    error::{Error, Result},
    process,
    rpc::{Rpc, Wire},
};

const SIDECAR: &str = include_str!("terminal.cjs");

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(super) enum TerminalEvent {
    Output { data: String },
    Exit { code: Option<i64> },
    Failed { message: String },
}

#[derive(Serialize)]
pub(super) struct TerminalLaunch {
    executable: PathBuf,
    arguments: &'static [&'static str],
}

impl TerminalLaunch {
    pub fn new(executable: PathBuf, arguments: &'static [&'static str]) -> Result<Self> {
        if !executable.is_absolute() {
            return Err(Error::InvalidInput(
                "The terminal program requires an absolute path.",
            ));
        }
        Ok(Self {
            executable,
            arguments,
        })
    }
}

#[derive(Clone, Default)]
pub(super) struct Terminals(Arc<Mutex<HashMap<Uuid, Rpc>>>);

impl Terminals {
    pub fn start(
        &self,
        root: &Path,
        cols: u16,
        rows: u16,
        emit: impl Fn(TerminalEvent) -> bool + Send + 'static,
    ) -> Result<Uuid> {
        self.launch(root, cols, rows, None, emit)
    }

    pub fn launch(
        &self,
        root: &Path,
        cols: u16,
        rows: u16,
        launch: Option<&TerminalLaunch>,
        emit: impl Fn(TerminalEvent) -> bool + Send + 'static,
    ) -> Result<Uuid> {
        dimensions(cols, rows)?;
        let module = pty_module()?;
        let mut command = process::command("node", &std::env::temp_dir())?;
        command.args(["--eval", SIDECAR, "--"]).arg(module);
        command.env_remove("NODE_OPTIONS");
        self.start_process(root, cols, rows, launch, emit, &mut command)
    }

    fn start_process(
        &self,
        root: &Path,
        cols: u16,
        rows: u16,
        launch: Option<&TerminalLaunch>,
        emit: impl Fn(TerminalEvent) -> bool + Send + 'static,
        command: &mut std::process::Command,
    ) -> Result<Uuid> {
        let (rpc, updates) = Rpc::start(command, "Node.js terminal host", Wire::JsonRpcLines)?;
        rpc.request(
            "start",
            json!({ "cwd":root, "cols":cols, "rows":rows, "launch":launch }),
        )?;
        let id = Uuid::new_v4();
        self.0.lock().unwrap().insert(id, rpc);
        let terminals = self.0.clone();
        std::thread::spawn(move || {
            let mut ended = false;
            for event in updates {
                match event["method"].as_str() {
                    Some("output") => {
                        let Some(data) = event["params"]["data"].as_str() else {
                            continue;
                        };
                        if !emit(TerminalEvent::Output {
                            data: data.to_owned(),
                        }) {
                            ended = true;
                            break;
                        }
                    }
                    Some("exit") => {
                        emit(TerminalEvent::Exit {
                            code: event["params"]["code"].as_i64(),
                        });
                        ended = true;
                        break;
                    }
                    _ => continue,
                }
            }
            let removed = terminals.lock().unwrap().remove(&id).is_some();
            if removed && !ended {
                emit(TerminalEvent::Failed {
                    message: "The terminal host disconnected.".into(),
                });
            }
        });
        Ok(id)
    }

    pub fn write(&self, id: Uuid, data: String) -> Result<()> {
        if data.len() > 64 * 1024 {
            return Err(Error::InvalidInput(
                "Terminal input is limited to 64 KiB per request.",
            ));
        }
        self.get(id)?.request("write", json!({ "data":data }))?;
        Ok(())
    }

    pub fn resize(&self, id: Uuid, cols: u16, rows: u16) -> Result<()> {
        dimensions(cols, rows)?;
        self.get(id)?
            .request("resize", json!({ "cols":cols, "rows":rows }))?;
        Ok(())
    }

    pub fn close(&self, id: Uuid) -> Result<()> {
        let rpc = self
            .0
            .lock()
            .unwrap()
            .remove(&id)
            .ok_or(Error::NotFound("Terminal not found."))?;
        let result = rpc.request("close", json!({}));
        rpc.close();
        result.map(|_| ())
    }

    fn get(&self, id: Uuid) -> Result<Rpc> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound("Terminal not found."))
    }
}

fn pty_module() -> Result<PathBuf> {
    let path = std::env::var_os("ELA_NODE_PTY_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/node-pty"));
    if !path.is_absolute() {
        return Err(Error::InvalidInput(
            "ELA_NODE_PTY_PATH must be an absolute path.",
        ));
    }
    dunce::canonicalize(path).map_err(|_| {
        Error::Unavailable(
            "Install Microsoft node-pty or set ELA_NODE_PTY_PATH to its absolute module directory."
                .into(),
        )
    })
}

fn dimensions(cols: u16, rows: u16) -> Result<()> {
    if !(1..=500).contains(&cols) || !(1..=500).contains(&rows) {
        return Err(Error::InvalidInput(
            "Terminal dimensions must be between 1 and 500.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::mpsc, time::Duration};

    use super::*;
    use crate::backend::tests::TestDirectory;

    #[cfg(windows)]
    #[test]
    #[ignore = "requires Node.js and the native Microsoft node-pty module"]
    fn native_terminal_returns_powershell_output_after_resize() {
        let temp = TestDirectory::new();
        let service = Terminals::default();
        let (send, receive) = mpsc::channel();
        let id = service
            .start(&temp.0, 80, 24, move |event| send.send(event).is_ok())
            .unwrap();
        service.resize(id, 90, 30).unwrap();
        service
            .write(
                id,
                "[Console]::WriteLine('ELA_PTY_NATIVE_'+'CHECK')\r".into(),
            )
            .unwrap();
        let until = std::time::Instant::now() + Duration::from_secs(8);
        let mut output = String::new();
        while let Ok(event) =
            receive.recv_timeout(until.saturating_duration_since(std::time::Instant::now()))
        {
            match event {
                TerminalEvent::Output { data } => {
                    output.push_str(&data);
                    if output.contains("ELA_PTY_NATIVE_CHECK") {
                        break;
                    }
                }
                _ => break,
            }
        }
        let _ = service.close(id);
        assert!(output.contains("ELA_PTY_NATIVE_CHECK"));
    }

    #[test]
    fn terminal_bridge_opens_streams_resizes_and_closes_a_pty() {
        let temp = TestDirectory::new();
        let module = temp.0.join("fake-pty.cjs");
        fs::write(
            &module,
            r#"
            const assert = require('node:assert/strict');
            exports.spawn = (shell, args, options) => {
                assert.ok(shell);
                assert.equal(options.cols, 80);
                assert.equal(options.rows, 24);
                let data;
                let exit;
                return {
                    onData(callback) { data = callback; data('ready'); },
                    onExit(callback) { exit = callback; },
                    write(input) { data('echo:' + input); },
                    resize(cols, rows) { data('size:' + cols + ':' + rows); },
                    kill() { exit({ exitCode: 0 }); }
                };
            };
        "#,
        )
        .unwrap();
        let mut command = process::command("node", &temp.0).unwrap();
        command.args(["--eval", SIDECAR, "--"]).arg(&module);
        let terminal = Terminals::default();
        let (send, receive) = mpsc::channel();
        let id = terminal
            .start_process(
                &temp.0,
                80,
                24,
                None,
                move |event| send.send(event).is_ok(),
                &mut command,
            )
            .unwrap();
        let next = || receive.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(next(), TerminalEvent::Output { data } if data == "ready"));
        terminal.write(id, "hello".into()).unwrap();
        assert!(matches!(next(), TerminalEvent::Output { data } if data == "echo:hello"));
        assert!(matches!(
            terminal.resize(id, 0, 20),
            Err(Error::InvalidInput(_))
        ));
        terminal.resize(id, 100, 40).unwrap();
        assert!(matches!(next(), TerminalEvent::Output { data } if data == "size:100:40"));
        terminal.close(id).unwrap();
        assert!(matches!(next(), TerminalEvent::Exit { code: Some(0) }));
        assert!(matches!(
            terminal.write(id, "ignored".into()),
            Err(Error::NotFound(_))
        ));
    }
}
