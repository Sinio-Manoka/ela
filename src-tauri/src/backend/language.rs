use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

use super::{
    error::{Error, Result},
    files, process,
    rpc::{Rpc, Wire},
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum ServerKind {
    Rust,
    TypeScript,
    Python,
    Cpp,
    Go,
}

impl ServerKind {
    fn executable(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Rust => ("rust-analyzer", &[]),
            Self::TypeScript => ("typescript-language-server", &["--stdio"]),
            Self::Python => ("pyright-langserver", &["--stdio"]),
            Self::Cpp => ("clangd", &[]),
            Self::Go => ("gopls", &[]),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(super) enum LanguageEvent {
    Diagnostics { data: Value },
    Notice { severity: u64, message: String },
    Disconnected,
}

#[derive(Debug, Serialize)]
pub(super) struct Started {
    pub id: Uuid,
    pub capabilities: Value,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub(super) struct Position {
    pub line: u32,
    pub character: u32,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Feature {
    Hover,
    Definition,
    References,
    Completion,
    DocumentSymbols,
}

struct Instance {
    rpc: Rpc,
    root: PathBuf,
    documents: Mutex<HashMap<String, Document>>,
    incremental: bool,
    save: Option<bool>,
}

struct Document {
    text: String,
    version: i32,
}

#[derive(Clone, Default)]
pub(super) struct LanguageServers(Arc<Mutex<HashMap<Uuid, Arc<Instance>>>>);

impl LanguageServers {
    pub fn start(
        &self,
        root: PathBuf,
        kind: ServerKind,
        emit: impl Fn(LanguageEvent) -> bool + Send + 'static,
    ) -> Result<Started> {
        let (binary, args) = kind.executable();
        let mut command = process::command(binary, &root)?;
        command.args(args);
        self.start_process(root, emit, &mut command, binary)
    }

    fn start_process(
        &self,
        root: PathBuf,
        emit: impl Fn(LanguageEvent) -> bool + Send + 'static,
        command: &mut std::process::Command,
        label: &str,
    ) -> Result<Started> {
        let root_uri = uri(&root)?;
        let name = root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Workspace");
        let folders = json!([{"uri":root_uri,"name":name}]);
        let (rpc, notifications) = Rpc::start(command, label, Wire::ContentLength)?;
        let init = rpc.request(
            "initialize",
            json!({
                "processId": std::process::id(),
                "clientInfo": {"name":"Ela", "version":env!("CARGO_PKG_VERSION")},
                "rootUri": root_uri,
                "workspaceFolders": folders,
                "capabilities": {
                    "general":{"positionEncodings":["utf-16"]},
                    "workspace":{"configuration":true,"workspaceFolders":true},
                    "textDocument":{"synchronization":{"didSave":true}}
                },
            }),
        )?;
        let capabilities = init["capabilities"].clone();
        if !capabilities.is_object() {
            return Err(Error::Runtime(
                "The LSP server omitted its capabilities.".into(),
            ));
        }
        if capabilities["positionEncoding"]
            .as_str()
            .is_some_and(|encoding| encoding != "utf-16")
        {
            return Err(Error::Runtime(
                "The LSP server requires an unsupported position encoding.".into(),
            ));
        }
        let sync = &capabilities["textDocumentSync"];
        let incremental = sync.as_i64().or_else(|| sync["change"].as_i64()) == Some(2);
        let save = match &sync["save"] {
            Value::Bool(true) => Some(false),
            Value::Object(_) => Some(sync["save"]["includeText"] == true),
            _ => None,
        };
        let id = Uuid::new_v4();
        let instance = Arc::new(Instance {
            rpc: rpc.clone(),
            root,
            documents: Mutex::new(HashMap::new()),
            incremental,
            save,
        });
        rpc.notify("initialized", json!({}))?;
        self.0.lock().unwrap().insert(id, instance.clone());
        let servers = self.0.clone();
        std::thread::spawn(move || {
            for message in notifications {
                let method = message["method"].as_str().unwrap_or("");
                let params = &message["params"];
                if let Some(id) = message.get("id") {
                    let result = match method {
                        "workspace/configuration" => rpc.respond(
                            id.clone(),
                            Value::Array(
                                params["items"]
                                    .as_array()
                                    .map(|items| vec![Value::Null; items.len()])
                                    .unwrap_or_default(),
                            ),
                        ),
                        "workspace/workspaceFolders" => rpc.respond(id.clone(), folders.clone()),
                        "workspace/applyEdit" => rpc.respond(id.clone(), json!({"applied":false})),
                        _ => rpc.unsupported(id.clone()),
                    };
                    if result.is_err() {
                        break;
                    }
                } else {
                    let event = match method {
                        "textDocument/publishDiagnostics"
                            if inside(&instance.root, &params["uri"]) =>
                        {
                            Some(LanguageEvent::Diagnostics {
                                data: params.clone(),
                            })
                        }
                        "window/showMessage" => {
                            params["message"]
                                .as_str()
                                .map(|message| LanguageEvent::Notice {
                                    severity: params["type"].as_u64().unwrap_or(3),
                                    message: message.to_owned(),
                                })
                        }
                        _ => None,
                    };
                    if event.is_some_and(|event| !emit(event)) {
                        break;
                    }
                }
            }
            if servers.lock().unwrap().remove(&id).is_some() {
                emit(LanguageEvent::Disconnected);
            }
            rpc.close();
        });
        Ok(Started { id, capabilities })
    }

    pub fn open_document(
        &self,
        id: Uuid,
        path: &str,
        language_id: &str,
        text: String,
    ) -> Result<()> {
        if language_id.is_empty() || text.len() > 4 * 1024 * 1024 {
            return Err(Error::InvalidInput(
                "Provide a language ID and document text up to 4 MiB.",
            ));
        }
        let server = self.get(id)?;
        let uri = server.document_uri(path)?;
        let mut documents = server.documents.lock().unwrap();
        if documents.contains_key(&uri) {
            return Err(Error::Conflict(
                "This language-server document is already open.",
            ));
        }
        server.rpc.notify(
            "textDocument/didOpen",
            json!({
                "textDocument":{"uri":uri,"languageId":language_id,"version":1,"text":text}
            }),
        )?;
        documents.insert(uri, Document { text, version: 1 });
        Ok(())
    }

    pub fn change_document(
        &self,
        id: Uuid,
        path: &str,
        text: String,
        expected_version: i32,
    ) -> Result<i32> {
        if text.len() > 4 * 1024 * 1024 {
            return Err(Error::InvalidInput("Document text exceeds 4 MiB."));
        }
        let server = self.get(id)?;
        let uri = server.document_uri(path)?;
        let mut documents = server.documents.lock().unwrap();
        let document = documents.get_mut(&uri).ok_or(Error::NotFound(
            "This language-server document is not open.",
        ))?;
        if document.version != expected_version {
            return Err(Error::Conflict(
                "The language-server document version changed.",
            ));
        }
        let next = document
            .version
            .checked_add(1)
            .ok_or(Error::Conflict("Reopen the language-server document."))?;
        let change = if server.incremental {
            json!({"range":{"start":{"line":0,"character":0},"end":end_position(&document.text)},"text":text})
        } else {
            json!({"text":text})
        };
        server.rpc.notify(
            "textDocument/didChange",
            json!({
                "textDocument":{"uri":uri,"version":next},
                "contentChanges":[change],
            }),
        )?;
        *document = Document {
            text,
            version: next,
        };
        Ok(next)
    }

    pub fn save_document(&self, id: Uuid, path: &str) -> Result<()> {
        let server = self.get(id)?;
        let uri = server.document_uri(path)?;
        let documents = server.documents.lock().unwrap();
        let document = documents.get(&uri).ok_or(Error::NotFound(
            "This language-server document is not open.",
        ))?;
        if let Some(include_text) = server.save {
            let mut params = json!({"textDocument":{"uri":uri}});
            if include_text {
                params["text"] = json!(document.text);
            }
            server.rpc.notify("textDocument/didSave", params)?;
        }
        Ok(())
    }

    pub fn close_document(&self, id: Uuid, path: &str) -> Result<()> {
        let server = self.get(id)?;
        let uri = server.document_uri(path)?;
        let mut documents = server.documents.lock().unwrap();
        if !documents.contains_key(&uri) {
            return Err(Error::NotFound(
                "This language-server document is not open.",
            ));
        }
        server
            .rpc
            .notify("textDocument/didClose", json!({"textDocument":{"uri":uri}}))?;
        documents.remove(&uri);
        Ok(())
    }

    pub fn query(
        &self,
        id: Uuid,
        path: &str,
        feature: Feature,
        position: Option<Position>,
    ) -> Result<Value> {
        let server = self.get(id)?;
        let uri = server.document_uri(path)?;
        let mut params = json!({"textDocument":{"uri":uri}});
        let method = match feature {
            Feature::DocumentSymbols => "textDocument/documentSymbol",
            other => {
                params["position"] =
                    json!(position.ok_or(Error::InvalidInput("Provide a document position."))?);
                match other {
                    Feature::Hover => "textDocument/hover",
                    Feature::Definition => "textDocument/definition",
                    Feature::References => {
                        params["context"] = json!({"includeDeclaration":true});
                        "textDocument/references"
                    }
                    Feature::Completion => "textDocument/completion",
                    Feature::DocumentSymbols => unreachable!(),
                }
            }
        };
        server.rpc.request(method, params)
    }

    pub fn stop(&self, id: Uuid) -> Result<()> {
        let server = self
            .0
            .lock()
            .unwrap()
            .remove(&id)
            .ok_or(Error::NotFound("Language server not found."))?;
        let result = server
            .rpc
            .request("shutdown", Value::Null)
            .and_then(|_| server.rpc.notify("exit", Value::Null));
        server.rpc.close();
        result
    }

    fn get(&self, id: Uuid) -> Result<Arc<Instance>> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound("Language server not found."))
    }
}

impl Instance {
    fn document_uri(&self, path: &str) -> Result<String> {
        let file = files::existing(&self.root, path)?;
        if !file.is_file() {
            return Err(Error::InvalidInput("Select a regular file."));
        }
        uri(&file)
    }
}

fn uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| Error::InvalidInput("The path cannot be represented as a file URI."))
}

fn inside(root: &Path, uri: &Value) -> bool {
    uri.as_str()
        .and_then(|uri| Url::parse(uri).ok())
        .and_then(|uri| uri.to_file_path().ok())
        .and_then(|path| dunce::canonicalize(path).ok())
        .is_some_and(|path| path.starts_with(root))
}

fn end_position(text: &str) -> Position {
    let mut end = Position {
        line: 0,
        character: 0,
    };
    let mut previous_cr = false;
    for character in text.chars() {
        match character {
            '\r' => {
                end.line += 1;
                end.character = 0;
            }
            '\n' if previous_cr => {}
            '\n' => {
                end.line += 1;
                end.character = 0;
            }
            _ => end.character += character.len_utf16() as u32,
        }
        previous_cr = character == '\r';
    }
    end
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::mpsc, time::Duration};

    use super::*;
    use crate::backend::tests::TestDirectory;

    #[test]
    #[ignore = "requires gopls and a Go toolchain on PATH"]
    fn installed_gopls_returns_go_symbol_hover() {
        let output = Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
        fs::create_dir_all(&output).unwrap();
        let temp = TestDirectory::under(&output);
        let root = dunce::canonicalize(&temp.0).unwrap();
        let source = "package main\n\nfunc Greetings() string { return \"hello\" }\n";
        fs::write(root.join("go.mod"), "module example.test/ela\n\ngo 1.22\n").unwrap();
        fs::write(root.join("main.go"), source).unwrap();
        let service = LanguageServers::default();
        let (executable, args) = ServerKind::Go.executable();
        let mut command = process::command(executable, &root).unwrap();
        command
            .args(args)
            .env("GOPLSCACHE", root.join("gopls-cache"))
            .env("GOCACHE", root.join("go-cache"))
            .env("GOMODCACHE", root.join("go-mod-cache"))
            .env("GOPROXY", "off")
            .env("GOSUMDB", "off")
            .env("GOTOOLCHAIN", "local");
        let id = service
            .start_process(root, |_| true, &mut command, executable)
            .unwrap()
            .id;
        service
            .open_document(id, "main.go", "go", source.into())
            .unwrap();
        let hover = service.query(
            id,
            "main.go",
            Feature::Hover,
            Some(Position {
                line: 2,
                character: 7,
            }),
        );
        let _ = service.stop(id);
        assert!(hover.unwrap().to_string().contains("Greetings"));
    }

    #[test]
    fn language_server_round_trip_exercises_utf16_edits_diagnostics_and_queries() {
        let temp = TestDirectory::new();
        let root = dunce::canonicalize(&temp.0).unwrap();
        fs::write(root.join("source.rs"), "line\r\n😀!").unwrap();
        let mut command = process::command("node", &root).unwrap();
        command.args(["--eval", include_str!("language_fixture.cjs")]);
        let (send, receive) = mpsc::channel();
        let service = LanguageServers::default();
        let started = service
            .start_process(
                root,
                move |event| send.send(event).is_ok(),
                &mut command,
                "Fixture LSP",
            )
            .unwrap();
        let id = started.id;
        assert_eq!(started.capabilities["hoverProvider"], true);
        assert!(matches!(
            service.open_document(id, "../outside", "rust", "bad".into()),
            Err(Error::InvalidInput(_))
        ));
        service
            .open_document(id, "source.rs", "rust", "line\r\n😀!".into())
            .unwrap();
        assert!(
            matches!(receive.recv_timeout(Duration::from_secs(5)).unwrap(),
            LanguageEvent::Diagnostics { data } if data["diagnostics"][0]["message"] == "fixture")
        );
        assert!(matches!(
            service.change_document(id, "source.rs", "stale".into(), 0),
            Err(Error::Conflict(_))
        ));
        assert_eq!(
            service
                .change_document(id, "source.rs", "changed".into(), 1)
                .unwrap(),
            2
        );
        service.save_document(id, "source.rs").unwrap();
        assert!(matches!(
            service.query(id, "source.rs", Feature::Hover, None),
            Err(Error::InvalidInput(_))
        ));
        let hover = service
            .query(
                id,
                "source.rs",
                Feature::Hover,
                Some(Position {
                    line: 0,
                    character: 1,
                }),
            )
            .unwrap();
        assert_eq!(hover["contents"], "fixture hover");
        service.close_document(id, "source.rs").unwrap();
        assert!(service.close_document(id, "source.rs").is_err());
        service.stop(id).unwrap();
        assert!(matches!(service.stop(id), Err(Error::NotFound(_))));
    }
}
