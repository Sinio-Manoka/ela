use super::*;
use crate::backend::tests::TestDirectory;
use crate::backend::{
    tests::{FakeVault, add_memory_note},
    workspaces,
};
use rmcp::{
    ServiceExt,
    model::{CallToolRequestParams, CallToolResult, ClientConfig},
    service::{ClientLifecycleMode, ClientServiceExt},
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, mpsc},
    time::Duration,
};
use tokio::sync::watch;

fn hub(temp: &TestDirectory) -> Hub {
    let mut hub = Hub::new(temp.store(), memory::Search::default());
    hub.vault = Arc::new(vault::Vault(Arc::new(FakeVault::default())));
    hub
}

async fn wire(
    hub: Hub,
    workspace: Option<Uuid>,
    global: bool,
    project: bool,
) -> (
    client::Client,
    watch::Sender<bool>,
    mpsc::Receiver<gateway::ToolEvent>,
) {
    let (events, receiver) = mpsc::channel();
    let (stop, ended) = watch::channel(false);
    let gateway = gateway::Gateway::new(hub, workspace, global, project, ended, events);
    let (server, client) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let service = gateway.serve(server).await.unwrap();
        let _ = service.waiting().await;
    });
    let client = ClientConfig::default()
        .serve_with_lifecycle(
            client,
            ClientLifecycleMode::Discover {
                preferred_versions: vec![rmcp::model::ProtocolVersion::LATEST],
            },
        )
        .await
        .unwrap();
    (client, stop, receiver)
}

async fn call(client: &client::Client, name: &str, value: Value) -> CallToolResult {
    let mut params = CallToolRequestParams::new(name.to_owned());
    params.arguments = value.as_object().cloned();
    tokio::time::timeout(Duration::from_secs(10), client.peer().call_tool(params))
        .await
        .unwrap()
        .unwrap()
}

fn result_json(result: CallToolResult) -> Value {
    assert_ne!(result.is_error, Some(true), "{:?}", result.content);
    let text = serde_json::to_value(result.content).unwrap();
    serde_json::from_str(text[0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn catalog_is_local_persistent_and_rejects_unsafe_urls() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let remote = |url: &str| Settings {
        name: "Docs".into(),
        enabled: false,
        transport: Transport::Http {
            url: url.into(),
            client_id: None,
        },
    };
    for url in [
        "http://example.com/mcp",
        "https://user:secret@example.com/mcp",
        "https://example.com/mcp?token=secret",
        "file:///test",
    ] {
        assert!(hub.save(None, remote(url)).is_err());
    }
    let server = hub.save(None, remote("https://example.com/mcp")).unwrap();
    let reloaded = hub.list().unwrap();
    assert_eq!(reloaded.len(), 1);
    assert_eq!(reloaded[0].server.id, server.id);
    assert!(!reloaded[0].server.settings.enabled);
    hub.remove(server.id).unwrap();
    assert!(hub.list().unwrap().is_empty());
}

#[test]
fn oauth_sized_secrets_are_fragmented_in_the_vault_and_never_in_settings() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let server = hub
        .save(
            None,
            Settings {
                name: "Remote".into(),
                enabled: true,
                transport: Transport::Http {
                    url: "https://example.com/mcp".into(),
                    client_id: None,
                },
            },
        )
        .unwrap();
    let secret = json!({"type":"oauth","test": "large-fixture-credential".repeat(900)}).to_string();
    hub.vault.store_key(server.id, &secret).unwrap();
    assert_eq!(
        hub.vault.load_key(server.id).unwrap().as_deref(),
        Some(secret.as_str())
    );
    assert!(hub.list().unwrap()[0].authenticated);
    let text = std::fs::read_to_string(temp.store().directory().join("backend.json")).unwrap();
    assert!(!text.contains("large-fixture-credential"));
    hub.sign_out(server.id).unwrap();
    assert!(hub.current(&server).is_err());
    assert!(hub.vault.load_key(server.id).unwrap().is_none());
}

#[tokio::test]
async fn knowledge_wire_enforces_turn_scopes_current_project_and_revocation() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let workspace = workspaces::open(&hub.store, &temp.workspace("selected")).unwrap();
    let other = workspaces::open(&hub.store, &temp.workspace("other")).unwrap();
    let global_node = add_memory_note(
        &hub.store,
        memory::Scope::Global,
        "Rust architecture global documentation",
        0,
    )
    .unwrap()
    .nodes[0]
        .id;
    let project_node = add_memory_note(
        &hub.store,
        memory::Scope::Workspace {
            workspace_id: workspace.id,
        },
        "Rust architecture project documentation",
        0,
    )
    .unwrap()
    .nodes[0]
        .id;
    let other_node = add_memory_note(
        &hub.store,
        memory::Scope::Workspace {
            workspace_id: other.id,
        },
        "Rust architecture private other project",
        0,
    )
    .unwrap()
    .nodes[0]
        .id;
    for (global, project) in [(false, false), (true, false), (false, true), (true, true)] {
        let (client, stop, _events) = wire(hub.clone(), Some(workspace.id), global, project).await;
        let tools = client.list_all_tools().await.unwrap();
        assert_eq!(
            tools.iter().any(|tool| tool.name == "query_knowledge"),
            global || project
        );
        let result = call(
            &client,
            "query_knowledge",
            json!({"query":"Rust architecture"}),
        )
        .await;
        if !global && !project {
            assert_eq!(result.is_error, Some(true));
        } else {
            let result = result_json(result);
            let nodes: Vec<_> = result["sources"]
                .as_array()
                .unwrap()
                .iter()
                .map(|source| {
                    assert!(
                        source["source"]
                            .as_str()
                            .unwrap()
                            .starts_with("ela-knowledge://")
                    );
                    assert_eq!(source["title"], "Fixture note");
                    source["nodeId"].as_str().unwrap().to_owned()
                })
                .collect();
            assert_eq!(nodes.contains(&global_node.to_string()), global);
            assert_eq!(nodes.contains(&project_node.to_string()), project);
            assert!(!nodes.contains(&other_node.to_string()));
            assert_eq!(
                call(
                    &client,
                    "query_knowledge",
                    json!({"query":"Rust","workspaceId":other.id})
                )
                .await
                .is_error,
                Some(true)
            );
        }
        stop.send(true).unwrap();
        let mut request = CallToolRequestParams::new("query_knowledge");
        request.arguments = json!({"query":"Rust"}).as_object().cloned();
        let revoked = client.peer().call_tool(request).await;
        assert!(revoked.is_err() || revoked.unwrap().is_error == Some(true));
        client.cancel().await.unwrap();
    }
    let (client, _stop, _events) = wire(hub, None, false, true).await;
    assert!(client.list_all_tools().await.unwrap().iter().all(|tool| !tool.name.ends_with("_knowledge")));
    assert_eq!(
        call(
            &client,
            "query_knowledge",
            json!({"query":"Rust","scope":"workspace"})
        )
        .await
        .is_error,
        Some(true)
    );
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn knowledge_model_lives_only_for_the_active_bridge_turn() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let temp = TestDirectory::new();
    let hub = hub(&temp);
    add_memory_note(&hub.store, memory::Scope::Global, "Rust knowledge note", 0).unwrap();
    for cancel in [false, true] {
        let bridge = hub.bridge(None, true, false).unwrap();
        let cancel_turn = bridge.revoker();
        let descriptor = bridge.descriptor().unwrap();
        let port = descriptor["env"][0]["value"].as_str().unwrap();
        let token = descriptor["env"][1]["value"].as_str().unwrap();
        let mut socket = tokio::net::TcpStream::connect(format!("127.0.0.1:{port}"))
            .await
            .unwrap();
        socket
            .write_all(format!("{token}\n").as_bytes())
            .await
            .unwrap();
        let mut ack = [0; 3];
        socket.read_exact(&mut ack).await.unwrap();
        assert_eq!(&ack, b"OK\n");
        let client = ClientConfig::default()
            .serve(socket.into_split())
            .await
            .unwrap();
        assert!(!hub.search.has_loaded_model());
        for _ in 0..2 {
            let result = call(&client, "query_knowledge", json!({"query":"Rust"})).await;
            assert!(
                !result_json(result)["sources"]
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
            assert!(hub.search.has_loaded_model());
        }
        if cancel {
            cancel_turn.send(true).unwrap();
            tokio::time::timeout(Duration::from_secs(5), async {
                while hub.search.has_loaded_model() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            drop(bridge);
        } else {
            drop(bridge);
            assert!(!hub.search.has_loaded_model());
        }
        client.cancel().await.unwrap();
    }
}

#[tokio::test]
async fn chat_title_tool_is_available_without_knowledge_and_validates_suggestions() {
    let temp = TestDirectory::new();
    let (client, _stop, events) = wire(hub(&temp), None, false, false).await;
    let tools = client.list_all_tools().await.unwrap();
    assert!(tools.iter().any(|tool| tool.name == "suggest_chat_title"));
    assert!(!tools.iter().any(|tool| tool.name == "edit_knowledge"));
    let (result, ()) = tokio::join!(
        call(&client, "suggest_chat_title", json!({"title":"  Project setup  "})),
        async {
            let gateway::ToolEvent::ChatTitleSuggested { title, accepted } = next_event(&events).await else {
                panic!("Expected a title suggestion");
            };
            assert_eq!(title, "Project setup");
            accepted.send(true).unwrap();
        }
    );
    assert_ne!(result.is_error, Some(true));
    assert_eq!(
        call(&client, "suggest_chat_title", json!({"title":"\n"})).await.is_error,
        Some(true)
    );
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn knowledge_edits_require_approval_and_stop_at_disabled_or_stale_scopes() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let workspace = workspaces::open(&hub.store, &temp.workspace("selected")).unwrap();
    let project = memory::Scope::Workspace {
        workspace_id: workspace.id,
    };
    let (client, _stop, events) = wire(hub.clone(), Some(workspace.id), true, true).await;
    assert!(
        client
            .list_all_tools()
            .await
            .unwrap()
            .iter()
            .any(|tool| tool.name == "edit_knowledge")
    );

    async fn review(
        events: &mpsc::Receiver<gateway::ToolEvent>,
    ) -> (Value, tokio::sync::oneshot::Sender<bool>) {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Ok(gateway::ToolEvent::Request {
                    arguments, reply, ..
                }) = events.try_recv()
                {
                    return (arguments, reply);
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap()
    }

    let add = json!({"scope":"workspace","action":"add","kind":"fact","title":"Cache policy","content":"Cache expires every 12 minutes."});
    let (added, ()) = tokio::join!(call(&client, "edit_knowledge", add), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(preview["scope"], "Project");
        assert_eq!(preview["after"]["title"], "Cache policy");
        assert!(memory::get(&hub.store, project).unwrap().nodes.is_empty());
        answer.send(true).unwrap();
    });
    let id = result_json(added)["nodeId"].clone();
    let update = json!({"scope":"workspace","action":"update","nodeId":id,"expectedRevision":1,"content":"Cache expires every 5 minutes."});
    let (updated, ()) = tokio::join!(call(&client, "edit_knowledge", update), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(
            preview["before"]["content"],
            "Cache expires every 12 minutes."
        );
        assert_eq!(
            preview["after"]["content"],
            "Cache expires every 5 minutes."
        );
        answer.send(true).unwrap();
    });
    assert_eq!(result_json(updated)["revision"], 2);
    let delete = json!({"scope":"workspace","action":"delete","nodeId":id,"expectedRevision":2});
    let stale = json!({"scope":"workspace","action":"delete","nodeId":id,"expectedRevision":1});
    assert_eq!(
        call(&client, "edit_knowledge", stale).await.is_error,
        Some(true)
    );
    let (denied, ()) = tokio::join!(call(&client, "edit_knowledge", delete.clone()), async {
        let (_, answer) = review(&events).await;
        answer.send(false).unwrap();
    });
    assert_eq!(denied.is_error, Some(true));
    assert_eq!(memory::get(&hub.store, project).unwrap().nodes.len(), 1);
    let (deleted, ()) = tokio::join!(call(&client, "edit_knowledge", delete), async {
        let (_, answer) = review(&events).await;
        answer.send(true).unwrap();
    });
    assert_eq!(result_json(deleted)["revision"], 3);
    assert!(memory::get(&hub.store, project).unwrap().nodes.is_empty());
    assert!(
        memory::get(&hub.store, memory::Scope::Global)
            .unwrap()
            .nodes
            .is_empty()
    );

    let global_add = json!({"scope":"global","action":"add","title":"Summary style","content":"Prefer compact summaries."});
    let (saved, ()) = tokio::join!(call(&client, "edit_knowledge", global_add), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(preview["scope"], "Global");
        answer.send(true).unwrap();
    });
    let saved = result_json(saved);
    assert_eq!(saved["revision"], 1);
    assert_eq!(memory::get(&hub.store, project).unwrap().revision, 3);

    let global_add = json!({"scope":"global","action":"add","title":"Another preference","content":"Use plain wording."});
    let (blocked, ()) = tokio::join!(call(&client, "edit_knowledge", global_add), async {
        let (_, answer) = review(&events).await;
        memory::set_settings(
            &hub.store,
            memory::Settings {
                enabled: false,
                ..Default::default()
            },
        )
        .unwrap();
        answer.send(true).unwrap();
    });
    assert_eq!(blocked.is_error, Some(true));
    assert!(client.list_all_tools().await.unwrap().iter().all(|tool| !tool.name.ends_with("_knowledge")));
    assert_eq!(
        call(&client, "query_knowledge", json!({"query":"Cache"}))
            .await
            .is_error,
        Some(true)
    );
    assert!(memory::get(&hub.store, project).is_err());
    memory::set_settings(&hub.store, memory::Settings::default()).unwrap();
    assert_eq!(
        memory::get(&hub.store, memory::Scope::Global)
            .unwrap()
            .nodes
            .len(),
        1
    );
    assert_eq!(memory::get(&hub.store, project).unwrap().revision, 3);

    let existing = add_memory_note(&hub.store, project, "Original project note", 3)
        .unwrap()
        .nodes[0]
        .id;
    let linked = |neighbor: Value| {
        json!({"scope":"workspace","action":"add","title":"Cache config",
        "content":"Set TTL per project.","expectedRevision":4,
        "links":[{"nodeId":neighbor,"relation":"configures"}]})
    };
    assert_eq!(
        call(&client, "edit_knowledge", linked(saved["nodeId"].clone()))
            .await
            .is_error,
        Some(true)
    );
    let (denied, ()) = tokio::join!(
        call(&client, "edit_knowledge", linked(json!(existing))),
        async {
            let (_, answer) = review(&events).await;
            answer.send(false).unwrap();
        }
    );
    assert_eq!(denied.is_error, Some(true));
    assert_eq!(memory::get(&hub.store, project).unwrap().nodes.len(), 1);
    let (saved_link, ()) = tokio::join!(
        call(&client, "edit_knowledge", linked(json!(existing))),
        async {
            let (preview, answer) = review(&events).await;
            assert!(preview["before"].is_null());
            assert_eq!(preview["after"]["content"], "Set TTL per project.");
            assert_eq!(preview["relationships"]["before"], json!([]));
            let edge = &preview["relationships"]["after"][0];
            assert_eq!(edge["source"], "Cache config");
            assert_eq!(edge["sourceId"], preview["nodeId"]);
            assert_eq!(edge["label"], "configures");
            assert_eq!(edge["target"], "Fixture note");
            assert_eq!(edge["targetId"], json!(existing));
            assert_eq!(edge["sourceKind"], preview["after"]["kind"]);
            assert_eq!(edge["added"], true);
            assert!(memory::get(&hub.store, project).unwrap().edges.is_empty());
            answer.send(true).unwrap();
        }
    );
    let saved_link = result_json(saved_link);
    assert_eq!(saved_link["relationshipsAdded"], 1);
    let graph = memory::get(&hub.store, project).unwrap();
    assert_eq!(graph.revision, 5);
    assert_eq!(graph.edges[0].target, existing);
    assert_eq!(json!(graph.edges[0].source), saved_link["nodeId"]);

    let link_only = json!({"scope":"workspace","action":"update","nodeId":saved_link["nodeId"],
        "expectedRevision":5,"links":[{"nodeId":existing,"relation":"uses","direction":"incoming"}]});
    let (linked_existing, ()) = tokio::join!(call(&client, "edit_knowledge", link_only), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(preview["before"]["content"], "Set TTL per project.");
        assert_eq!(preview["before"], preview["after"]);
        let before = &preview["relationships"]["before"];
        assert_eq!(before[0]["added"], false);
        let after = &preview["relationships"]["after"];
        assert_eq!(after[0]["source"], "Fixture note");
        assert_eq!(after[0]["label"], "uses");
        assert_eq!(after[0]["target"], "Cache config");
        assert_eq!(after[0]["added"], true);
        assert_eq!(after[1], before[0]);
        answer.send(true).unwrap();
    });
    assert_eq!(result_json(linked_existing)["relationshipsAdded"], 1);
    assert_eq!(memory::get(&hub.store, project).unwrap().edges.len(), 2);

    let rename = json!({"scope":"workspace","action":"update","nodeId":saved_link["nodeId"],
        "expectedRevision":6,"title":"Project cache"});
    let (renamed, ()) = tokio::join!(call(&client, "edit_knowledge", rename), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(preview["before"]["title"], "Cache config");
        assert_eq!(preview["after"]["title"], "Project cache");
        assert_eq!(
            preview["relationships"]["before"][0]["source"],
            "Cache config"
        );
        assert_eq!(
            preview["relationships"]["after"][0]["source"],
            "Project cache"
        );
        answer.send(true).unwrap();
    });
    assert_eq!(result_json(renamed)["revision"], 7);

    let delete = json!({"scope":"workspace","action":"delete","nodeId":saved_link["nodeId"],
        "expectedRevision":7});
    let (denied_delete, ()) = tokio::join!(call(&client, "edit_knowledge", delete), async {
        let (preview, answer) = review(&events).await;
        assert_eq!(preview["before"]["content"], "Set TTL per project.");
        assert!(preview["after"].is_null());
        assert_eq!(
            preview["relationships"]["before"].as_array().unwrap().len(),
            2
        );
        assert_eq!(preview["relationships"]["after"], json!([]));
        answer.send(false).unwrap();
    });
    assert_eq!(denied_delete.is_error, Some(true));
    assert_eq!(memory::get(&hub.store, project).unwrap().edges.len(), 2);
}

#[tokio::test]
async fn stdio_and_http_connections_page_tools_and_keep_tokens_out_of_catalogs() {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    std::fs::create_dir_all(hub.store.directory()).unwrap();
    let node = crate::backend::process::executable("node").unwrap();
    let local = hub
        .save(
            None,
            Settings {
                name: "Local".into(),
                enabled: true,
                transport: Transport::Stdio {
                    command: node.to_str().unwrap().into(),
                    args: vec![
                        "--eval".into(),
                        include_str!("fixture.cjs").into(),
                        "--".into(),
                        "stdio".into(),
                    ],
                    env_vars: vec![],
                },
            },
        )
        .unwrap();
    assert_eq!(hub.check(local.id).await.unwrap(), 2);
    assert_eq!(
        result_json(
            call(
                &hub.connection(&local).await.unwrap(),
                "echo",
                json!({"value":"local"})
            )
            .await
        ),
        json!({"value":"local"})
    );
    hub.remove(local.id).unwrap();
    let mut child = tokio::process::Command::new(node)
        .args(["--eval", include_str!("fixture.cjs"), "--", "http"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut line = String::new();
    tokio::time::timeout(
        Duration::from_secs(5),
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
    )
    .await
    .unwrap()
    .unwrap();
    let port: u16 = line.trim().parse().unwrap();
    let remote = hub
        .save(
            None,
            Settings {
                name: "Remote".into(),
                enabled: true,
                transport: Transport::Http {
                    url: format!("http://127.0.0.1:{port}/mcp"),
                    client_id: None,
                },
            },
        )
        .unwrap();
    assert!(hub.check(remote.id).await.is_err());
    hub.set_token(remote.id, Some("synthetic-fixture-token".into()))
        .unwrap();
    assert_eq!(hub.check(remote.id).await.unwrap(), 2);
    let remote = hub.server(remote.id).unwrap();
    let client = hub.connection(&remote).await.unwrap();
    assert_eq!(
        result_json(call(&client, "echo", json!({"value":"remote"})).await),
        json!({"value":"remote"})
    );
    hub.sign_out(remote.id).unwrap();
    assert!(client.is_closed());
    assert!(hub.current(&remote).is_err());
    assert!(
        !std::fs::read_to_string(hub.store.directory().join("backend.json"))
            .unwrap()
            .contains("synthetic-fixture-token")
    );
    child.kill().await.unwrap();
}

async fn next_event(events: &mpsc::Receiver<gateway::ToolEvent>) -> gateway::ToolEvent {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(event) = events.try_recv() {
                return event;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn external_tools_require_approval_and_cancel_pending_requests() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    std::fs::create_dir_all(hub.store.directory()).unwrap();
    let server = hub
        .save(
            None,
            Settings {
                name: "Fixture".into(),
                enabled: true,
                transport: Transport::Stdio {
                    command: crate::backend::process::executable("node")
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .into(),
                    args: vec![
                        "--eval".into(),
                        include_str!("fixture.cjs").into(),
                        "--".into(),
                        "stdio".into(),
                    ],
                    env_vars: vec![],
                },
            },
        )
        .unwrap();
    let (client, stop, events) = wire(hub.clone(), None, false, false).await;
    let client = Arc::new(client);
    let tool = client
        .list_all_tools()
        .await
        .unwrap()
        .into_iter()
        .find(|tool| {
            tool.description
                .as_deref()
                .is_some_and(|text| text.contains("/ echo."))
        })
        .unwrap();
    assert!(tool.annotations.is_none());
    for allowed in [false, true] {
        let client = client.clone();
        let name = tool.name.to_string();
        let pending =
            tokio::spawn(async move { call(&client, &name, json!({"value":"approved"})).await });
        let gateway::ToolEvent::Request {
            id, target, reply, ..
        } = next_event(&events).await
        else {
            panic!("approval expected")
        };
        assert_eq!(target, format!("mcp:{}:echo", server.id));
        assert!(!pending.is_finished());
        reply.send(allowed).unwrap();
        let result = pending.await.unwrap();
        if allowed {
            assert_eq!(
                serde_json::to_value(&result).unwrap()["resultType"],
                "complete"
            );
            assert_eq!(result_json(result), json!({"value":"approved"}));
            assert!(
                matches!(next_event(&events).await, gateway::ToolEvent::Started { id: event, .. } if event == id)
            );
            assert!(
                matches!(next_event(&events).await, gateway::ToolEvent::Finished { id: event, failed: false } if event == id)
            );
        } else {
            assert_eq!(result.is_error, Some(true));
        }
        assert!(
            matches!(next_event(&events).await, gateway::ToolEvent::Released { id: event } if event == id)
        );
    }

    let task_client = client.clone();
    let name = tool.name.to_string();
    let pending = tokio::spawn(async move { call(&task_client, &name, json!({})).await });
    let gateway::ToolEvent::Request { id, reply, .. } = next_event(&events).await else {
        panic!("approval expected")
    };
    pending.abort();
    assert!(
        matches!(next_event(&events).await, gateway::ToolEvent::Released { id: event } if event == id)
    );
    assert!(reply.is_closed());

    let task_client = client.clone();
    let name = tool.name.to_string();
    let pending = tokio::spawn(async move { call(&task_client, &name, json!({})).await });
    let gateway::ToolEvent::Request { reply, .. } = next_event(&events).await else {
        panic!("approval expected")
    };
    let mut disabled = server.settings.clone();
    disabled.enabled = false;
    hub.save(Some(server.id), disabled).unwrap();
    reply.send(true).unwrap();
    assert_eq!(pending.await.unwrap().is_error, Some(true));
    stop.send(true).unwrap();
}

#[tokio::test]
async fn oauth_sign_in_validates_state_persists_tokens_and_restores_the_connection() {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let mut child =
        tokio::process::Command::new(crate::backend::process::executable("node").unwrap())
            .args(["--eval", include_str!("fixture.cjs"), "--", "oauth"])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
    let mut line = String::new();
    tokio::time::timeout(
        Duration::from_secs(5),
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
    )
    .await
    .unwrap()
    .unwrap();
    let port: u16 = line.trim().parse().unwrap();
    let server = hub
        .save(
            None,
            Settings {
                name: "OAuth".into(),
                enabled: true,
                transport: Transport::Http {
                    url: format!("http://127.0.0.1:{port}/mcp"),
                    client_id: None,
                },
            },
        )
        .unwrap();
    for valid in [true, false] {
        let old = hub.vault.load_key(server.id).unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            hub.sign_in(server.id, |authorize| {
                let authorize = url::Url::parse(&authorize).unwrap();
                assert!(
                    authorize
                        .query_pairs()
                        .any(|(key, value)| key == "code_challenge_method" && value == "S256")
                );
                let redirect = authorize
                    .query_pairs()
                    .find(|(key, _)| key == "redirect_uri")
                    .unwrap()
                    .1
                    .into_owned();
                let state = authorize
                    .query_pairs()
                    .find(|(key, _)| key == "state")
                    .unwrap()
                    .1
                    .into_owned();
                let mut callback = url::Url::parse(&redirect).unwrap();
                callback
                    .query_pairs_mut()
                    .append_pair("code", "synthetic-code")
                    .append_pair("state", if valid { &state } else { "wrong-state" });
                tokio::spawn(async move {
                    let response = reqwest::get(callback).await.unwrap();
                    assert_eq!(response.status().as_u16(), if valid { 200 } else { 400 });
                });
                Ok(())
            }),
        )
        .await
        .unwrap();
        if valid {
            result.unwrap();
            assert!(hub.list().unwrap()[0].authenticated);
            assert_eq!(hub.check(server.id).await.unwrap(), 2);
            assert!(
                hub.vault
                    .load_key(server.id)
                    .unwrap()
                    .unwrap()
                    .contains("synthetic-oauth-access")
            );
        } else {
            assert!(result.is_err());
            assert_eq!(hub.vault.load_key(server.id).unwrap(), old);
        }
    }
    let old = hub.vault.load_key(server.id).unwrap();
    assert!(
        hub.sign_in(server.id, |_| {
            hub.cancel_sign_in(server.id);
            Ok(())
        })
        .await
        .is_err()
    );
    assert_eq!(hub.vault.load_key(server.id).unwrap(), old);
    hub.sign_out(server.id).unwrap();
    child.kill().await.unwrap();
}

#[tokio::test]
#[ignore = "requires ELA_TEST_RELAY_EXE pointing at a built Ela binary"]
async fn built_executable_relays_stdio_without_launching_the_gui() {
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let bridge = hub.bridge(None, true, false).unwrap();
    let descriptor = bridge.descriptor().unwrap();
    let path = std::env::var("ELA_TEST_RELAY_EXE").unwrap();
    let mut command = crate::backend::process::at(std::path::Path::new(&path), &temp.0);
    command.arg("--ela-mcp-stdio");
    for item in descriptor["env"].as_array().unwrap() {
        command.env(
            item["name"].as_str().unwrap(),
            item["value"].as_str().unwrap(),
        );
    }
    let mut command = tokio::process::Command::from(command);
    command
        .kill_on_drop(true)
        .stderr(std::process::Stdio::null());
    let transport = rmcp::transport::TokioChildProcess::new(command).unwrap();
    let client = tokio::time::timeout(
        Duration::from_secs(10),
        ClientConfig::default().serve(transport),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        client.list_all_tools().await.unwrap()[0].name,
        "query_knowledge"
    );
    bridge.revoke();
    assert!(
        tokio::time::timeout(Duration::from_secs(5), client.list_all_tools())
            .await
            .expect("Revoking the bridge must close the relay even while stdin is idle")
            .is_err()
    );
    tokio::time::timeout(Duration::from_secs(5), client.cancel())
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires installed Codex and ELA_TEST_RELAY_EXE; no model requests"]
async fn installed_codex_uses_the_bridge_on_start_and_resume_without_a_model_request() {
    use crate::backend::rpc::{Rpc, Wire};
    let temp = TestDirectory::new();
    let hub = hub(&temp);
    let root = temp.workspace("codex");
    let home = temp.0.join("isolated-codex-home");
    std::fs::create_dir_all(&home).unwrap();
    let mut id = None;
    for _ in 0..2 {
        let bridge = hub.bridge(None, true, false).unwrap();
        let mut config = bridge.codex_config().unwrap();
        config["mcp_servers"][WORKSPACE_TOOLS_ID]["command"] =
            json!(std::env::var("ELA_TEST_RELAY_EXE").unwrap());
        config["model_provider"] = json!("fixture");
        config["model_providers"] = json!({"fixture":{"name":"Offline fixture",
            "base_url":"http://127.0.0.1:9/v1","wire_api":"responses"}});
        let mut command =
            crate::backend::process::command("codex", std::path::Path::new(&root)).unwrap();
        command
            .args(["app-server", "--listen", "stdio://"])
            .env("CODEX_HOME", &home);
        let (rpc, _events) = Rpc::start(&mut command, "Installed Codex", Wire::CodexLines).unwrap();
        rpc.request(
            "initialize",
            json!({"clientInfo":{"name":"ela-mcp-test","version":"0.1.0"},
            "capabilities":{"experimentalApi":true}}),
        )
        .unwrap();
        rpc.notify("initialized", Value::Null).unwrap();
        let mut params = json!({"cwd":root,"approvalPolicy":"untrusted","sandbox":"read-only",
            "model":"offline-fixture","config":config});
        let method = if let Some(id) = &id {
            params["threadId"] = json!(id);
            "thread/resume"
        } else {
            "thread/start"
        };
        let response = rpc
            .begin(method, params)
            .unwrap()
            .wait(Duration::from_secs(30))
            .unwrap();
        let current = response["thread"]["id"].as_str().unwrap().to_owned();
        if let Some(id) = &id {
            assert_eq!(id, &current);
        }
        let catalog = rpc
            .begin(
                "mcpServerStatus/list",
                json!({"threadId":current,"serverName":WORKSPACE_TOOLS_ID}),
            )
            .unwrap()
            .wait(Duration::from_secs(30))
            .unwrap();
        assert!(
            catalog["data"]
                .as_array()
                .unwrap()
                .iter()
                .any(|server| server["name"] == WORKSPACE_TOOLS_ID
                    && server["tools"].get("query_knowledge").is_some()),
            "{catalog}"
        );
        let result = rpc
            .request(
                "mcpServer/tool/call",
                json!({"threadId":current,"server":WORKSPACE_TOOLS_ID,
            "tool":"query_knowledge","arguments":{"query":"offline smoke"}}),
            )
            .unwrap();
        assert_ne!(result["isError"], true, "{result}");
        if id.is_none() {
            rpc.request("thread/inject_items", json!({"threadId":current,
                "items":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Synthetic offline history"}]}]})).unwrap();
        }
        id = Some(current);
        rpc.close();
        bridge.revoke();
    }
}
