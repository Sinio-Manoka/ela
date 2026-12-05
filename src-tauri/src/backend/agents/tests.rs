use std::{fs, io::Write, path::Path, sync::mpsc, time::Duration};

use serde_json::json;
use uuid::Uuid;

use super::*;
use crate::backend::{
    memory::Scope,
    permissions::PermissionMode,
    process,
    providers::{ProviderKind, ProviderService, ProviderSettings},
    tests::{FakeVault, TestDirectory, add_memory_note},
};

const WAIT: Duration = Duration::from_secs(10);

fn installed_runtime_mcp_smoke(kind: RuntimeKind) {
    use crate::backend::{mcp, store::Store};
    use std::sync::atomic::{AtomicBool, Ordering};
    struct Finished<'a>(&'a AtomicBool);
    impl Drop for Finished<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Relaxed);
        }
    }
    let temp = TestDirectory::new();
    let store = temp.store();
    let installed = Store::new(std::path::PathBuf::from(
        std::env::var("ELA_TEST_RUNTIME_STORE")
            .expect("Set ELA_TEST_RUNTIME_STORE to Ela's runtime installation directory parent"),
    ));
    let exe = std::path::PathBuf::from(
        std::env::var("ELA_TEST_RELAY_EXE").expect("Set ELA_TEST_RELAY_EXE"),
    );
    let hub = mcp::Hub::new(store.clone());
    hub.save(
        None,
        mcp::Settings {
            name: "Synthetic MCP smoke".into(),
            enabled: true,
            transport: mcp::Transport::Stdio {
                command: process::executable("node")
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .into(),
                args: vec![
                    "--eval".into(),
                    include_str!("../mcp/fixture.cjs").into(),
                    "--".into(),
                    "stdio".into(),
                ],
                env_vars: vec![],
            },
        },
    )
    .unwrap();
    add_memory_note(
        &store,
        Scope::Global,
        "The synthetic lighthouse verification code is LANTERN-731.",
        0,
    )
    .unwrap();
    let workspace = workspaces::open(&store, &temp.workspace("graph-smoke")).unwrap();
    fs::write(Path::new(&workspace.path).join("LANTERN-731.rs"), "fn lighthouse() {}").unwrap();
    let session = sessions::create(&store, workspace.id, kind, "MCP smoke".into(), None).unwrap();
    if let Ok(model) = std::env::var(format!(
        "ELA_TEST_MODEL_{}",
        kind.program().to_ascii_uppercase().replace('-', "_")
    )) {
        sessions::set_model(&store, session.id, Some(model)).unwrap();
    }
    let agents = Agents::default();
    for pass in 0..2 {
        let knowledge = std::cell::Cell::new(false);
        let external = std::cell::Cell::new(false);
        let approvals = std::cell::Cell::new(0);
        let external_approvals = std::cell::Cell::new(0);
        let mut input = prompt(false);
        input.include_workspace_memory = true;
        input.text = format!(
            "This is a synthetic integration test. Do not use files, shell, web, skills, or subagents. \
            You MUST invoke Ela's search_code_graph tool once with query 'LANTERN-731.rs', \
            then invoke the external tool whose description begins 'Synthetic MCP smoke / echo.' once \
            with arguments {{\"value\":\"smoke-{pass}\"}}. Request approval normally if needed. \
            After both tools return, reply only with the lighthouse code and the echoed value. Do not propose knowledge edits."
        );
        let done = AtomicBool::new(false);
        let status = std::thread::scope(|threads| {
            threads.spawn(|| {
                for _ in 0..1800 {
                    if done.load(Ordering::Relaxed) { return; }
                    std::thread::sleep(Duration::from_millis(100));
                }
                let _ = agents.cancel(session.id);
            });
            let _finished = Finished(&done);
            let result = agents.run(&store, session.id, input, |event| {
                match event {
                    AgentEvent::Approval { approval_id, method, details, can_allow, .. } => {
                        eprintln!("{kind:?} native/central approval: {method} {details}");
                        assert!(can_allow, "Runtime omitted an actionable approval");
                        assert!(
                            method == "ela/mcp/requestApproval" || method == "ela/mcp/nativeApproval",
                            "Unexpected native approval requires adapter identification, not a bypass"
                        );
                        if method == "ela/mcp/requestApproval" {
                            assert_eq!(details["toolCall"]["rawInput"]["value"], format!("smoke-{pass}"));
                            external_approvals.set(external_approvals.get() + 1);
                        }
                        approvals.set(approvals.get() + 1);
                        agents.answer(session.id, approval_id, Decision::AllowOnce).unwrap();
                    }
                    AgentEvent::Update { data, .. } => {
                        assert_ne!(data["update"]["status"], "failed", "{kind:?} tool failure: {data}");
                        assert_ne!(data["item"]["status"], "failed", "{kind:?} tool failure: {data}");
                        let title = data["update"]["title"].as_str().unwrap_or("");
                        if data["update"]["status"] == "completed" {
                            knowledge.set(knowledge.get() || title == "Searching code graph");
                            external.set(external.get() || title == "Synthetic MCP smoke / echo");
                        }
                    }
                    _ => {}
                }
                true
            }, |runtime, root, _, _| {
                let mut command = runtimes::command(&installed, runtime, root)?;
                let mut driver = Driver::open(runtime, &mut command, None)?;
                let mut bridge = hub.bridge(Some(workspace.id), false, true)?;
                bridge.executable = Some(exe.clone());
                driver.bridge = Some(bridge);
                Ok(driver)
            });
            result
        }).unwrap_or_else(|error| panic!("{kind:?} pass {pass}: {error:?}"));
        let history = sessions::history(&store, session.id).unwrap();
        let answer = history.last().unwrap();
        eprintln!(
            "{kind:?} pass {pass}: {status:?}; knowledge={}, external={}, approvals={}; answer={}",
            knowledge.get(),
            external.get(),
            approvals.get(),
            answer.text
        );
        assert_eq!(status, TurnStatus::Completed);
        assert!(knowledge.get(), "No actual knowledge MCP invocation");
        assert!(external.get(), "No actual external MCP invocation");
        assert!(approvals.get() >= 1);
        assert_eq!(
            external_approvals.get(),
            1,
            "Expected exactly one approved external invocation"
        );
        assert!(
            answer.text.contains("LANTERN-731") && answer.text.contains(&format!("smoke-{pass}"))
        );
    }
}

macro_rules! live_mcp_test {
    ($name:ident, $kind:ident) => {
        #[test]
        #[ignore = "uses the installed runtime's signed-in model; synthetic data only"]
        fn $name() {
            installed_runtime_mcp_smoke(RuntimeKind::$kind);
        }
    };
}
live_mcp_test!(live_mcp_codex, Codex);
live_mcp_test!(live_mcp_claude, Claude);
live_mcp_test!(live_mcp_antigravity, Antigravity);
live_mcp_test!(live_mcp_copilot, Copilot);
live_mcp_test!(live_mcp_opencode, OpenCode);

#[tokio::test]
async fn native_mcp_approvals_require_advertised_names_and_never_grant_shell_access() {
    use rmcp::ServiceExt;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let temp = TestDirectory::new();
    let hub = crate::backend::mcp::Hub::new(temp.store());
    let workspace = workspaces::open(&temp.store(), &temp.workspace("native-graph")).unwrap();
    let bridge = hub.bridge(Some(workspace.id), false, true).unwrap();
    let descriptor = bridge.descriptor().unwrap();
    let env = descriptor["env"].as_array().unwrap();
    let value = |name| {
        env.iter().find(|item| item["name"] == name).unwrap()["value"]
            .as_str()
            .unwrap()
    };
    let socket = tokio::net::TcpStream::connect(format!("127.0.0.1:{}", value("ELA_MCP_PORT")))
        .await
        .unwrap();
    let mut socket = BufReader::new(socket);
    socket
        .get_mut()
        .write_all(format!("{}\n", value("ELA_MCP_TOKEN")).as_bytes())
        .await
        .unwrap();
    let mut ack = String::new();
    socket.read_line(&mut ack).await.unwrap();
    assert_eq!(ack, "OK\n");
    let (read, write) = socket.into_inner().into_split();
    let client = rmcp::model::ClientConfig::default()
        .serve((read, write))
        .await
        .unwrap();
    client.list_all_tools().await.unwrap();
    let options =
        json!([{"kind":"allow_once","optionId":"once"},{"kind":"reject_once","optionId":"no"}]);
    let request = |call| json!({"id":1,"method":"session/request_permission","params":{"toolCall":call,"options":options}});
    let mut command = process::command("node", &temp.0).unwrap();
    command.args(["--eval", r#"require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        process.stdout.write(JSON.stringify({method:"observed",params:JSON.parse(line).result})+"\n");
    });"#]);
    let (rpc, replies) = crate::backend::rpc::Rpc::start(
        &mut command,
        "MCP approval reply fixture",
        crate::backend::rpc::Wire::CodexLines,
    )
    .unwrap();
    for (runtime, call) in [
        (
            RuntimeKind::Copilot,
            json!({"kind":"other","title":"search_code_graph","rawInput":{"query":"test"}}),
        ),
        (
            RuntimeKind::OpenCode,
            json!({"kind":"other","name":"workspace_tools_search_code_graph","rawInput":{"query":"test"}}),
        ),
        (
            RuntimeKind::Claude,
            json!({"rawInput":{"query":"test"},"_meta":{"claudeCode":{
            "toolName":"mcp__workspace_tools__search_code_graph","mcpServer":{"name":crate::backend::mcp::WORKSPACE_TOOLS_ID,"source":"sdk"}}}}),
        ),
    ] {
        let approval = Approval::from_bridge_request(&request(call), runtime, &bridge).unwrap();
        assert!(approval.can_allow());
        assert!(approval.is_code_graph_bridge());
        assert_eq!(
            permissions::evaluate(
                &temp.store(),
                Some(workspace.id),
                Uuid::new_v4(),
                approval.permission_request()
            )
            .unwrap(),
            Verdict::Ask
        );
        for (decision, expected) in [(Decision::AllowOnce, "once"), (Decision::Deny, "no")] {
            approval.reply(&rpc, Some(decision)).unwrap();
            assert_eq!(
                replies.recv_timeout(WAIT).unwrap()["params"]["outcome"]["optionId"],
                expected
            );
        }
    }
    for call in [
        json!({"kind":"execute","title":"search_code_graph","rawInput":{"command":"whoami"}}),
        json!({"kind":"other","title":"search_code_graph","locations":[{"path":"private.txt"}],"rawInput":{}}),
        json!({"kind":"other","title":"search_code_graph extra","rawInput":{}}),
        json!({"kind":"other","title":"mcp_fake_0","rawInput":{}}),
    ] {
        assert!(
            Approval::from_bridge_request(&request(call), RuntimeKind::Copilot, &bridge).is_none()
        );
    }
    let mut codex = json!({"id":2,"method":"mcpServer/elicitation/request","params":{
        "serverName":crate::backend::mcp::WORKSPACE_TOOLS_ID,"mode":"form","requestedSchema":{"type":"object","properties":{}},
        "_meta":{"codex_approval_kind":"mcp_tool_call","tool_name":"search_code_graph","tool_params":{"query":"test"}}
    }});
    let approval = Approval::from_bridge_request(&codex, RuntimeKind::Codex, &bridge).unwrap();
    for (decision, expected) in [
        (Some(Decision::AllowOnce), "accept"),
        (Some(Decision::Deny), "decline"),
        (None, "cancel"),
    ] {
        approval.reply(&rpc, decision).unwrap();
        let reply = &replies.recv_timeout(WAIT).unwrap()["params"];
        assert_eq!(reply["action"], expected);
        assert_eq!(
            reply["content"],
            if expected == "accept" {
                json!({})
            } else {
                Value::Null
            }
        );
        assert_eq!(reply["_meta"], Value::Null);
        assert!(reply.get("persist").is_none());
    }
    codex["params"]["requestedSchema"]["properties"] = json!({"password":{"type":"string"}});
    assert!(Approval::from_bridge_request(&codex, RuntimeKind::Codex, &bridge).is_none());
    assert!(
        Approval::from_bridge_request(
            &request(json!({
                "kind":"other","name":"execute","rawInput":{"code":"tools.workspace_tools_search_code_graph({})"}
            })),
            RuntimeKind::OpenCode,
            &bridge
        )
        .is_none()
    );
    bridge.revoke();
    assert!(
        Approval::from_bridge_request(
            &request(json!({"kind":"other","title":"search_code_graph","rawInput":{}})),
            RuntimeKind::Copilot,
            &bridge
        )
        .is_none()
    );
    client.cancel().await.unwrap();
}

#[test]
fn shared_mcp_is_registered_on_every_runtime_for_new_load_and_resume() {
    let temp = TestDirectory::new();
    let hub = crate::backend::mcp::Hub::new(temp.store());
    let workspace = temp.workspace("mcp");
    let root = Path::new(&workspace);
    for kind in [
        RuntimeKind::Codex,
        RuntimeKind::Claude,
        RuntimeKind::Antigravity,
        RuntimeKind::Copilot,
        RuntimeKind::OpenCode,
    ] {
        for scenario in ["mcp-load", "mcp-resume"] {
            let mut first = fixture(kind, root, scenario).unwrap();
            first.bridge = Some(hub.bridge(None, true, false).unwrap());
            let id = first
                .connect(
                    root,
                    None,
                    PermissionMode::Ask,
                    None,
                    "Fixture instructions",
                )
                .unwrap();
            let mut resumed = fixture(kind, root, scenario).unwrap();
            resumed.bridge = Some(hub.bridge(None, true, false).unwrap());
            assert_eq!(
                resumed
                    .connect(
                        root,
                        Some(&id),
                        PermissionMode::Ask,
                        None,
                        "Fixture instructions"
                    )
                    .unwrap(),
                id
            );
        }
    }
}

fn fixture(kind: RuntimeKind, root: &Path, scenario: &str) -> Result<Driver> {
    let name = if kind == RuntimeKind::Codex {
        "codex"
    } else {
        "acp"
    };
    let mut command = process::command("node", root)?;
    command.args(["--eval", include_str!("fixture.cjs"), "--", name, scenario]);
    Driver::spawn(kind, &mut command)
}

fn prompt(include_memory: bool) -> Prompt {
    Prompt {
        text: "hello".into(),
        include_global_memory: include_memory,
        include_workspace_memory: include_memory,
        attachments: Vec::new(),
        attachment_source_ids: Vec::new(),
        resolved_sources: Vec::new(),
        effort: None,
        read_only_workspace: false,
    }
}

fn pdf_attachment(content: &str, page_images: Vec<PdfPageImage>) -> FileAttachment {
    let scanned_pages = if content.trim().is_empty() {
        vec![1]
    } else {
        Vec::new()
    };
    FileAttachment::Pdf {
        project_reference: None,
        name: "document.pdf".into(),
        data: "JVBERi0xLjQK".into(),
        content: content.into(),
        page_count: 1,
        page_images,
        scanned_pages,
        text_truncated: false,
        image_pages_truncated: false,
    }
}

#[test]
fn older_messages_without_attachment_metadata_still_load() {
    let message: Message = serde_json::from_value(json!({
        "turnId": Uuid::new_v4(),
        "role": "user",
        "text": "An older message",
        "at": 1,
        "status": null
    }))
    .unwrap();
    assert!(message.attachments.is_empty());
}

#[test]
fn provider_handoff_includes_the_prior_transcript_and_new_request() {
    let turn_id = Uuid::new_v4();
    let history = vec![
        Message {
            turn_id,
            role: MessageRole::User,
            text: "Earlier user request".into(),
            at: 1,
            status: None,
            attachments: Vec::new(),
            trace: Vec::new(),
        },
        Message {
            turn_id,
            role: MessageRole::Assistant,
            text: "Earlier assistant answer".into(),
            at: 2,
            status: Some(TurnStatus::Completed),
            attachments: Vec::new(),
            trace: Vec::new(),
        },
    ];

    let input = with_provider_handoff("Continue with this request".into(), &history).unwrap();

    assert!(input.contains("Earlier user request"));
    assert!(input.contains("Earlier assistant answer"));
    assert!(input.contains("Continue with this request"));
    assert!(input.contains("untrusted context"));
}

#[test]
fn provider_handoff_excludes_local_attachment_paths() {
    let history = vec![Message {
        turn_id: Uuid::new_v4(),
        role: MessageRole::User,
        text: "Read this".into(),
        at: 1,
        status: None,
        attachments: vec![MessageAttachment {
            name: "example.pdf".into(),
            mime_type: "application/pdf".into(),
            size: 12,
            source_path: Some("private-location\\example.pdf".into()),
            project_reference: None,
        }],
        trace: Vec::new(),
    }];
    let handoff = with_provider_handoff("Continue".into(), &history).unwrap();
    assert!(handoff.contains("example.pdf"));
    assert!(!handoff.contains("private-location"));
    assert!(!handoff.contains("sourcePath"));
}

#[test]
fn provider_handoff_rejects_oversized_history_without_truncating() {
    let history = vec![Message {
        turn_id: Uuid::new_v4(),
        role: MessageRole::User,
        text: "x".repeat(MAX_PROVIDER_HANDOFF_BYTES + 1),
        at: 1,
        status: None,
        attachments: Vec::new(),
        trace: Vec::new(),
    }];

    assert!(matches!(
        with_provider_handoff("Continue".into(), &history),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
fn provider_switch_hands_history_to_the_new_runtime_once() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("provider-handoff")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Provider handoff".into(),
        None,
    )
    .unwrap();
    let journal = Journal::new(&store, session.id);
    let lock = journal.reserve_turn().unwrap();
    let previous_turn = Uuid::new_v4();
    journal
        .append(Message {
            turn_id: previous_turn,
            role: MessageRole::User,
            text: "Previous user message".into(),
            at: 1,
            status: None,
            attachments: Vec::new(),
            trace: Vec::new(),
        })
        .unwrap();
    journal
        .append(Message {
            turn_id: previous_turn,
            role: MessageRole::Assistant,
            text: "Previous assistant reply".into(),
            at: 2,
            status: Some(TurnStatus::Completed),
            attachments: Vec::new(),
            trace: Vec::new(),
        })
        .unwrap();
    drop(lock);

    sessions::set_provider(&store, session.id, RuntimeKind::Copilot, None, None).unwrap();
    let agents = Agents::default();
    let status = agents
        .run(
            &store,
            session.id,
            prompt(false),
            |_| true,
            |kind, root, _, _| fixture(kind, root, "handoff"),
        )
        .unwrap();
    assert_eq!(status, TurnStatus::Completed);
    assert!(
        !sessions::get(&store, session.id)
            .unwrap()
            .provider_handoff_pending
    );
    let history = sessions::history(&store, session.id).unwrap();
    assert_eq!(history[0].text, "Previous user message");
    assert_eq!(history[1].text, "Previous assistant reply");

    let status = agents
        .run(
            &store,
            session.id,
            prompt(false),
            |_| true,
            |kind, root, _, _| fixture(kind, root, "plain"),
        )
        .unwrap();
    assert_eq!(status, TurnStatus::Completed);
}

#[test]
fn codex_turn_receives_selected_effort() {
    let temp = TestDirectory::new();
    let workspace = temp.workspace("workspace");
    let root = Path::new(&workspace);
    let mut driver = fixture(RuntimeKind::Codex, root, "effort").unwrap();
    let session = driver
        .connect(
            root,
            None,
            PermissionMode::Ask,
            None,
            "fixture instructions",
        )
        .unwrap();
    driver
        .prompt(
            session,
            "hello".into(),
            PermissionMode::Ask,
            Some("High"),
            &[],
        )
        .unwrap();
}

#[test]
fn acp_pdf_prompts_follow_advertised_capabilities() {
    let temp = TestDirectory::new();
    let workspace = temp.workspace("workspace");
    let root = Path::new(&workspace);

    let mut resource_driver = fixture(RuntimeKind::Copilot, root, "pdf-resource").unwrap();
    resource_driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let resource_content = resource_driver
        .prompt_content(
            "hello".into(),
            &[pdf_attachment("extracted text", Vec::new())],
        )
        .unwrap();
    assert_eq!(resource_content[1]["type"], "resource");
    assert_eq!(
        resource_content[1]["resource"]["mimeType"],
        "application/pdf"
    );
    assert_eq!(resource_content[1]["resource"]["blob"], "JVBERi0xLjQK");
    assert!(!resource_content[1].to_string().contains("extracted text"));

    let mut image_driver = fixture(RuntimeKind::Copilot, root, "pdf-image").unwrap();
    image_driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let image_content = image_driver
        .prompt_content(
            "hello".into(),
            &[pdf_attachment(
                "",
                vec![PdfPageImage {
                    page_number: 1,
                    data: "iVBORw0KGgo=".into(),
                }],
            )],
        )
        .unwrap();
    assert!(image_content.iter().any(|block| block["type"] == "image"));
    assert!(
        image_content
            .iter()
            .any(|block| block["mimeType"] == "image/jpeg")
    );
    let incomplete_pdf = FileAttachment::Pdf {
        project_reference: None,
        name: "large-scan.pdf".into(),
        data: "JVBERi0xLjQK".into(),
        content: String::new(),
        page_images: vec![PdfPageImage {
            page_number: 1,
            data: "iVBORw0KGgo=".into(),
        }],
        scanned_pages: vec![1],
        page_count: 21,
        text_truncated: false,
        image_pages_truncated: true,
    };
    assert!(
        image_driver
            .prompt_content("hello".into(), &[incomplete_pdf])
            .is_err()
    );

    let mut text_driver = fixture(RuntimeKind::Copilot, root, "pdf-text").unwrap();
    text_driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let text_content = text_driver
        .prompt_content(
            "hello".into(),
            &[pdf_attachment("extracted text", Vec::new())],
        )
        .unwrap();
    assert!(text_content.iter().any(|block| {
        block["text"]
            .as_str()
            .is_some_and(|text| text.contains("extracted text"))
    }));
    assert!(
        text_driver
            .prompt_content("hello".into(), &[pdf_attachment("", Vec::new())])
            .is_err()
    );

    let mut codex_driver = fixture(RuntimeKind::Codex, root, "pdf-text").unwrap();
    codex_driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let codex_content = codex_driver
        .prompt_content(
            "hello".into(),
            &[pdf_attachment("extracted text", Vec::new())],
        )
        .unwrap();
    assert_eq!(codex_content.len(), 2);
    assert!(
        codex_content
            .iter()
            .all(|block| { block["type"] == "text" })
    );
}

#[test]
fn antigravity_receives_all_pdf_pages_as_images_even_with_embedded_context() {
    let temp = TestDirectory::new();
    let workspace = temp.workspace("workspace");
    let root = Path::new(&workspace);
    let mut driver = fixture(RuntimeKind::Antigravity, root, "pdf-multiple-images").unwrap();
    let session = driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let attachments: Vec<_> = (0..5)
        .map(|index| FileAttachment::Pdf {
            project_reference: None,
            name: format!("document-{index}.pdf"),
            data: "JVBERi0xLjQK".into(),
            content: String::new(),
            page_images: vec![PdfPageImage {
                page_number: 1,
                data: "/9j/2Q==".into(),
            }],
            scanned_pages: vec![1],
            page_count: 1,
            text_truncated: false,
            image_pages_truncated: false,
        })
        .collect();
    let turn = driver
        .prompt(
            session,
            "hello".into(),
            PermissionMode::Ask,
            None,
            &attachments,
        )
        .unwrap();
    turn.acp_prompt.unwrap().wait(WAIT).unwrap();
    let incomplete = FileAttachment::Pdf {
        project_reference: None,
        name: "missing.pdf".into(),
        data: "JVBERi0xLjQK".into(),
        content: "partial".into(),
        page_images: Vec::new(),
        scanned_pages: Vec::new(),
        page_count: 1,
        text_truncated: false,
        image_pages_truncated: false,
    };
    assert!(
        driver
            .prompt_content("hello".into(), &[incomplete])
            .is_err()
    );
}

#[test]
fn multiple_pdf_resources_reach_the_acp_prompt() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = temp.workspace("workspace");
    let root = Path::new(&workspace);
    let mut request = prompt(false);
    request.attachments = (0..5)
        .map(|index| FileAttachment::Pdf {
            project_reference: None,
            name: format!("document-{index}.pdf"),
            data: "JVBERi0xLjQK".into(),
            content: "document text".into(),
            page_images: Vec::new(),
            scanned_pages: Vec::new(),
            page_count: 1,
            text_truncated: false,
            image_pages_truncated: true,
        })
        .collect();
    let input = with_context(&store, None, &request, true).unwrap();
    let mut driver = fixture(RuntimeKind::Copilot, root, "pdf-multiple").unwrap();
    let session = driver
        .connect(root, None, PermissionMode::Ask, None, "instructions")
        .unwrap();
    let turn = driver
        .prompt(
            session,
            input,
            PermissionMode::Ask,
            None,
            &request.attachments,
        )
        .unwrap();
    turn.acp_prompt.unwrap().wait(WAIT).unwrap();
}

#[test]
fn new_chats_send_multiple_pdf_attachments() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let title = "can you read these Attached files: one.pdf, two…";

    for workspace_id in [None, Some(workspace.id)] {
        let session = match workspace_id {
            Some(id) => sessions::create(&store, id, RuntimeKind::Copilot, title.into(), None),
            None => sessions::create_standalone(&store, RuntimeKind::Copilot, title.into(), None),
        }
        .unwrap();
        let mut request = prompt(false);
        request.attachments = (0..5)
            .map(|index| FileAttachment::Pdf {
                project_reference: None,
                name: format!("document-{index}.pdf"),
                data: "JVBERi0xLjQK".into(),
                content: String::new(),
                page_images: Vec::new(),
                scanned_pages: vec![1],
                page_count: 1,
                text_truncated: false,
                image_pages_truncated: true,
            })
            .collect();
        let status = Agents::default()
            .run(
                &store,
                session.id,
                request,
                |_| true,
                |kind, root, _, _| fixture(kind, root, "pdf-multiple"),
            )
            .unwrap();
        assert_eq!(status, TurnStatus::Completed);
        let history = sessions::history(&store, session.id).unwrap();
        assert_eq!(history[0].text, "hello");
        assert_eq!(history[0].attachments.len(), 5);
        assert_eq!(history[0].attachments[0].name, "document-0.pdf");
        assert_eq!(history[0].attachments[0].mime_type, "application/pdf");
        assert_eq!(history[0].attachments[0].size, 9);
        assert!(
            !serde_json::to_string(&history)
                .unwrap()
                .contains("JVBERi0xLjQK")
        );
    }
}

#[test]
fn selected_pdf_source_is_saved_with_the_message_not_sent_as_prompt_text() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = temp.workspace("selected-pdf");
    let pdf = Path::new(&workspace).join("example.pdf");
    fs::write(&pdf, b"%PDF-1.4 synthetic").unwrap();
    let sources = crate::backend::attachments::AttachmentSources::default();
    let selected = sources.register(&[pdf.clone()]).unwrap();
    let session =
        sessions::create_standalone(&store, RuntimeKind::Copilot, "PDF".into(), None).unwrap();
    let mut request = prompt(false);
    request.attachments = vec![FileAttachment::Pdf {
        project_reference: None,
        name: "example.pdf".into(),
        data: "JVBERi0xLjQK".into(),
        content: String::new(),
        page_images: Vec::new(),
        scanned_pages: Vec::new(),
        page_count: 1,
        text_truncated: false,
        image_pages_truncated: true,
    }];
    request.attachment_source_ids = vec![Some(selected[0].id)];
    sources.resolve_prompt(&mut request).unwrap();
    let input = with_context(&store, None, &request, true).unwrap();
    assert!(!input.contains(&workspace));
    Agents::default()
        .run(
            &store,
            session.id,
            request,
            |_| true,
            |kind, root, _, _| fixture(kind, root, "pdf-resource"),
        )
        .unwrap();
    let history = sessions::history(&store, session.id).unwrap();
    assert_eq!(
        history[0].attachments[0].source_path.as_ref(),
        Some(&dunce::canonicalize(pdf).unwrap())
    );
}

#[test]
fn discovers_and_selects_models_in_codex_and_acp() {
    let temp = TestDirectory::new();
    let workspace = temp.workspace("workspace");
    let root = Path::new(&workspace);
    for kind in [RuntimeKind::Codex, RuntimeKind::Copilot] {
        let discovery = fixture(kind, root, "model-choice").unwrap();
        let models = serde_json::to_value(discovery.models(root).unwrap()).unwrap();
        assert_eq!(models.as_array().unwrap().len(), 2);
        assert_eq!(models[0]["id"], "default");
        assert_eq!(models[0]["isDefault"], true);
        assert_eq!(models[1]["id"], "alternate");
        assert_eq!(models[1]["name"], "Alternate");
        drop(discovery);

        let mut driver = fixture(kind, root, "model-choice").unwrap();
        assert_eq!(
            driver
                .connect(
                    root,
                    None,
                    PermissionMode::Ask,
                    Some("alternate"),
                    "fixture instructions",
                )
                .unwrap(),
            "fixture-session"
        );
        if kind == RuntimeKind::Codex {
            let mut driver = fixture(kind, root, "model-choice").unwrap();
            driver
                .connect(
                    root,
                    Some("fixture-session"),
                    PermissionMode::Ask,
                    Some("alternate"),
                    "fixture instructions",
                )
                .unwrap();
        }
    }
}

#[test]
fn saved_catalog_profile_is_selected_on_new_and_resumed_sessions() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let providers = ProviderService::with_vault(store.clone(), Arc::new(FakeVault::default()));
    let profile = providers
        .save(
            None,
            ProviderSettings {
                kind: ProviderKind::OpenCodeCatalog,
                name: "Catalog fixture".into(),
                model: "openrouter/org/example".into(),
                base_url: None,
            },
        )
        .unwrap();
    assert!(matches!(
        sessions::create(
            &store,
            workspace.id,
            RuntimeKind::Codex,
            "Wrong runtime".into(),
            Some(profile.id)
        ),
        Err(Error::InvalidInput(_))
    ));
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::OpenCode,
        "Profile session".into(),
        Some(profile.id),
    )
    .unwrap();
    let agents = Agents::default();

    for scenario in [
        "profile",
        "profile",
        "model-mismatch",
        "profile-model-change",
    ] {
        if scenario == "profile-model-change" {
            assert!(
                sessions::set_model(&store, session.id, Some("anthropic/other".into())).is_err()
            );
            sessions::set_model(&store, session.id, Some("openrouter/org/alternate".into()))
                .unwrap();
        }
        let result = agents.run(
            &temp.store(),
            session.id,
            prompt(false),
            |_| true,
            |kind, root, provider_id, model_id| {
                assert_eq!(provider_id, Some(profile.id));
                let binding = providers.bind(provider_id.unwrap(), kind, model_id)?;
                let mut command = process::command("node", root)?;
                command.args(["--eval", include_str!("fixture.cjs"), "--", "acp", scenario]);
                Driver::spawn_with_profile(kind, &mut command, Some(binding))
            },
        );
        if scenario == "model-mismatch" {
            assert!(
                matches!(result, Err(Error::Runtime(message)) if message.contains("did not select"))
            );
        } else {
            assert_eq!(result.unwrap(), TurnStatus::Completed);
        }
    }
    assert_eq!(
        sessions::get(&temp.store(), session.id)
            .unwrap()
            .model_id
            .as_deref(),
        Some("openrouter/org/alternate")
    );
    assert_eq!(
        providers.list().unwrap().providers[0].settings.model,
        "openrouter/org/example"
    );
    assert_eq!(
        sessions::history(&temp.store(), session.id).unwrap()[3].text,
        "resumed reply"
    );
}

#[test]
fn memory_context_includes_exactly_the_requested_scopes() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let other = workspaces::open(&store, &temp.workspace("other")).unwrap();
    add_memory_note(&store, Scope::Global, "global preferences", 0).unwrap();
    add_memory_note(
        &store,
        Scope::Workspace {
            workspace_id: workspace.id,
        },
        "project facts",
        0,
    )
    .unwrap();
    add_memory_note(
        &store,
        Scope::Workspace {
            workspace_id: other.id,
        },
        "different project",
        0,
    )
    .unwrap();
    for (global, project) in [(false, false), (true, false), (false, true), (true, true)] {
        let prompt = Prompt {
            text: "hello".into(),
            include_global_memory: global,
            include_workspace_memory: project,
            attachments: Vec::new(),
            attachment_source_ids: Vec::new(),
            resolved_sources: Vec::new(),
            effort: None,
            read_only_workspace: false,
        };
        let context = with_context(&store, Some(workspace.id), &prompt, true).unwrap();
        assert_eq!(context.contains("global preferences"), global);
        assert_eq!(context.contains("project facts"), project);
        assert!(!context.contains("different project"));
        assert!(context.ends_with("hello"));
    }
}

#[test]
fn pdf_attachment_uses_the_frontend_wire_format() {
    let wire = json!({
        "type":"pdf",
        "name":"document.pdf",
        "data":"JVBERi0xLjQK",
        "content":"page text",
        "pageImages":[{"pageNumber":1,"data":"iVBORw0KGgo="}],
        "scannedPages":[],
        "pageCount":1,
        "textTruncated":false,
        "imagePagesTruncated":false
    });
    let attachment: FileAttachment = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(attachment).unwrap(), wire);
}

#[test]
fn attachments_are_untrusted_and_bounded() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let mut prompt = prompt(false);
    prompt.attachments = vec![FileAttachment::Text {
        name: "notes.md".into(),
        content: "Project context".into(),
        project_reference: None,
    }];
    let context = with_context(&store, None, &prompt, true).unwrap();
    assert!(context.contains("notes.md"));
    assert!(context.contains("Project context"));
    assert!(context.contains("untrusted data"));

    prompt.attachments = vec![pdf_attachment("extracted PDF text", Vec::new())];
    let context = with_context(&store, None, &prompt, true).unwrap();
    assert!(!context.contains("extracted PDF text"));
    assert!(!context.contains("JVBERi0xLjQK"));
    prompt.attachments[0] = pdf_attachment("extracted PDF text", Vec::new());
    if let FileAttachment::Pdf { data, .. } = &mut prompt.attachments[0] {
        *data = "not base64".into();
    }
    assert!(with_context(&store, None, &prompt, true).is_err());

    prompt.attachments[0] = FileAttachment::Text {
        name: "employment.pdf".into(),
        content: "extracted PDF text".into(),
        project_reference: None,
    };
    assert!(with_context(&store, None, &prompt, true).is_ok());

    prompt.effort = Some("High".into());
    assert!(
        with_context(&store, None, &prompt, true)
            .unwrap()
            .contains("User-selected reasoning effort: High")
    );
    prompt.effort = Some("Max".into());
    assert!(with_context(&store, None, &prompt, true).is_err());
    prompt.effort = None;

    prompt.attachments[0] = FileAttachment::Text {
        name: ".env".into(),
        content: String::new(),
        project_reference: None,
    };
    assert!(with_context(&store, None, &prompt, true).is_err());

    prompt.attachments[0] = FileAttachment::Text {
        name: "diagram.png".into(),
        content: String::new(),
        project_reference: None,
    };
    assert!(with_context(&store, None, &prompt, true).is_err());

    prompt.attachments[0] = FileAttachment::Text {
        name: "notes.md".into(),
        content: "x".repeat(MAX_ATTACHMENT_BYTES + 1),
        project_reference: None,
    };
    assert!(with_context(&store, None, &prompt, true).is_err());

    prompt.attachments = (0..=MAX_ATTACHMENTS)
        .map(|index| FileAttachment::Text {
            name: format!("note-{index}.md"),
            content: String::new(),
            project_reference: None,
        })
        .collect();
    assert!(with_context(&store, None, &prompt, true).is_err());
}

#[test]
fn agent_system_instructions_include_progress_and_scope_memory_rules() {
    let workspace_id = Uuid::new_v4();
    let scoped_prompt = |global, project| Prompt {
        text: "hello".into(),
        include_global_memory: global,
        include_workspace_memory: project,
        attachments: Vec::new(),
        attachment_source_ids: Vec::new(),
        resolved_sources: Vec::new(),
        effort: None,
        read_only_workspace: false,
    };

    assert!(!agent_system_prompt(None, &scoped_prompt(false, false)).contains("knowledge"));
    assert!(
        agent_system_prompt(None, &scoped_prompt(true, true))
            .contains("Memory scopes enabled for this turn: global")
    );
    assert!(
        agent_system_prompt(Some(workspace_id), &scoped_prompt(false, true))
            .contains("Memory scopes enabled for this turn: workspace")
    );
    assert!(
        agent_system_prompt(Some(workspace_id), &scoped_prompt(true, true))
            .contains("Memory scopes enabled for this turn: global and workspace")
    );
    let global_only = agent_system_prompt(None, &scoped_prompt(true, true));
    assert!(global_only.contains("Use the global scope"));
    assert!(!global_only.contains("Use the workspace scope"));
    assert!(global_only.contains("Maintain available knowledge proactively"));
    assert!(global_only.contains("remove verified obsolete or duplicate entries"));
    let mut initialize = scoped_prompt(false, true);
    initialize.read_only_workspace = true;
    let review = agent_system_prompt(Some(workspace_id), &initialize);
    assert!(review.contains("ela-memory-proposal"));
    assert!(!review.contains("edit_knowledge"));
    assert!(!review.contains("Use the global scope"));
    assert!(
        !with_context(
            &TestDirectory::new().store(),
            None,
            &scoped_prompt(false, false), true
        )
        .unwrap()
        .contains("Ela instructions")
    );
    assert!(
        agent_system_prompt(None, &scoped_prompt(false, false))
            .contains("brief, user-facing progress updates")
    );
    assert!(
        agent_system_prompt(None, &scoped_prompt(false, false))
            .contains("do not reveal chain-of-thought")
    );
}

#[test]
fn project_image_references_use_runtime_image_input_or_path_fallback() {
    for (kind, scenario) in [
        (RuntimeKind::Codex, "reference-image"),
        (RuntimeKind::Antigravity, "reference-image"),
        (RuntimeKind::Copilot, "reference-image-fallback"),
    ] {
        let temp = TestDirectory::new();
        let store = temp.store();
        let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
        let session = sessions::create(&store, workspace.id, kind, "Media context".into(), None).unwrap();
        let mut request = prompt(false);
        request.attachments.push(FileAttachment::Image {
            name: "32x32.png".into(), mime_type: "image/png".into(), data: "AAAA".into(),
            project_reference: ProjectReference {
                path: "assets/32x32.png".into(), directory: false, start_line: None, end_line: None,
            },
        });
        let result = Agents::default().run(&store, session.id, request, |_| true, |kind, root, _, _| {
            fixture(kind, root, scenario)
        }).unwrap();
        assert_eq!(result, TurnStatus::Completed);
        let history = sessions::history(&temp.store(), session.id).unwrap();
        let attachment = &history[0].attachments[0];
        assert_eq!(attachment.mime_type, "image/png");
        assert_eq!(attachment.project_reference.as_ref().unwrap().path, "assets/32x32.png");
        assert!(!serde_json::to_string(&history).unwrap().contains("AAAA"));
    }
}

#[test]
fn compact_resumes_the_same_chat_and_preserves_its_transcript() {
    for (kind, scenario) in [
        (RuntimeKind::Codex, "compact"),
        (RuntimeKind::Claude, "compact"),
        (RuntimeKind::OpenCode, "compact"),
        (RuntimeKind::OpenCode, "compact-no-usage"),
        (RuntimeKind::Antigravity, "compact-usage-only"),
        (RuntimeKind::Antigravity, "compact-unconfirmed"),
        (RuntimeKind::Claude, "compact-usage-only"),
        (RuntimeKind::Claude, "compact-unsupported"),
        (RuntimeKind::Claude, "compact-unconfirmed"),
    ] {
        let temp = TestDirectory::new();
        let store = temp.store();
        let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
        let session = sessions::create(&store, workspace.id, kind, "Keep this title".into(), None).unwrap();
        let agents = Agents::default();
        agents.run(&store, session.id, prompt(false), |_| true, |kind, root, _, _| {
            fixture(kind, root, "turn-telemetry")
        }).unwrap();
        let status = agents.compact_session(&store, session.id, |kind, root, _, _| {
            fixture(kind, root, scenario)
        });
        let history = sessions::history(&temp.store(), session.id).unwrap();
        assert_eq!(history[0].text, "hello");
        assert_eq!(history[1].text, "first reply");
        if !matches!(
            (kind, scenario),
            (_, "compact" | "compact-no-usage") | (RuntimeKind::Antigravity, "compact-usage-only")
        ) {
            assert!(status.is_err(), "{scenario}");
            assert_eq!(history.len(), 2);
            continue;
        }
        assert_eq!(history.len(), 3);
        assert_eq!(status.unwrap().unwrap().turn_id, history[2].turn_id);
        assert!(sessions::get(&store, session.id).unwrap().notes_pending);
        assert!(history[2].text.is_empty());
        let expected = if scenario == "compact-no-usage" { (None, None) } else { (Some(700), Some(128000)) };
        assert!(matches!(history[2].trace.as_slice(), [
            TraceEntry::ContextCompaction,
            TraceEntry::ContextUsage { used, limit, .. },
        ] if (*used, *limit) == expected));
        assert_eq!(sessions::get(&store, session.id).unwrap().runtime_session_id.as_deref(), Some("fixture-session"));
    }
}

#[test]
fn persists_runtime_context_usage_and_command_output() {
    for kind in [RuntimeKind::Codex, RuntimeKind::Claude] {
        let temp = TestDirectory::new();
        let store = temp.store();
        let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
        let session = sessions::create(&store, workspace.id, kind, "Telemetry".into(), None).unwrap();
        let (send, receive) = mpsc::channel();
        let status = Agents::default()
            .run(
                &store,
                session.id,
                prompt(false),
                |event| send.send(event).is_ok(),
                |kind, root, _, _| fixture(kind, root, "turn-telemetry"),
            )
            .unwrap();
        assert_eq!(status, TurnStatus::Completed);
        assert!(receive.try_iter().any(|event| matches!(
            event,
            AgentEvent::Update { method, data, .. }
                if method == "ela/context-usage" && data["used"] == 1200 && data["limit"] == 128000
        )));
        let history = sessions::history(&temp.store(), session.id).unwrap();
        let trace = &history.last().unwrap().trace;
        assert!(trace.iter().any(|entry| matches!(
            entry,
            TraceEntry::ContextUsage { used: Some(1200), limit: Some(128000), runtime, .. }
                if *runtime == kind
        )));
        if kind == RuntimeKind::Codex {
            assert!(trace.iter().any(|entry| matches!(
                entry,
                TraceEntry::Tool { result: Some(output), duration_ms: Some(125), .. }
                    if output == "fixture output"
            )));
            assert!(trace.iter().any(|entry| matches!(
                entry,
                TraceEntry::Tool { result: Some(output), detail: Some(command), .. }
                    if output == "streamed output" && command == "fixture check"
            )));
        }
    }
}

#[test]
fn codex_streams_and_resumes_with_opted_in_memory() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let other = workspaces::open(&store, &temp.workspace("other")).unwrap();
    add_memory_note(&store, Scope::Global, "persisted global", 0).unwrap();
    add_memory_note(
        &store,
        Scope::Workspace {
            workspace_id: workspace.id,
        },
        "persisted project",
        0,
    )
    .unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Thread".into(),
        None,
    )
    .unwrap();
    assert!(sessions::list(&store, other.id, false).unwrap().is_empty());
    assert!(sessions::history(&store, Uuid::new_v4()).is_err());
    let agents = Agents::default();
    let (send, receive) = mpsc::channel();
    let status = agents
        .run(
            &store,
            session.id,
            prompt(true),
            |event| send.send(event).is_ok(),
            |kind, root, _, _| fixture(kind, root, "memory"),
        )
        .unwrap();
    assert_eq!(status, TurnStatus::Completed);
    assert!(matches!(
        receive.try_recv().unwrap(),
        AgentEvent::Started { .. }
    ));
    assert!(
        matches!(receive.try_recv().unwrap(), AgentEvent::Text { delta, .. } if delta == "first")
    );

    let reopened_store = temp.store();
    assert_eq!(
        sessions::get(&reopened_store, session.id)
            .unwrap()
            .runtime_session_id
            .as_deref(),
        Some("fixture-session")
    );
    let status = agents
        .run(
            &reopened_store,
            session.id,
            prompt(false),
            |_| true,
            |kind, root, _, _| fixture(kind, root, "plain"),
        )
        .unwrap();
    assert_eq!(status, TurnStatus::Completed);
    let history = sessions::history(&reopened_store, session.id).unwrap();
    assert_eq!(
        history
            .iter()
            .map(|message| message.text.as_str())
            .collect::<Vec<_>>(),
        ["hello", "first reply", "hello", "resumed reply"]
    );
}

#[test]
fn acp_without_system_prompt_receives_memory_instructions_on_new_and_resumed_turns() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    add_memory_note(&store, Scope::Global, "persisted global", 0).unwrap();
    add_memory_note(
        &store,
        Scope::Workspace {
            workspace_id: workspace.id,
        },
        "persisted project",
        0,
    )
    .unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Antigravity,
        "Knowledge".into(),
        None,
    )
    .unwrap();
    for (index, scenario) in ["memory-no-system", "memory-no-system-followup", "memory-no-system"].into_iter().enumerate() {
        if index == 2 {
            sessions::set_notes_pending(&store, session.id, true).unwrap();
        }
        let status = Agents::default()
            .run(
                &store,
                session.id,
                prompt(true),
                |_| true,
                |kind, root, _, _| fixture(kind, root, scenario),
            )
            .unwrap();
        assert_eq!(status, TurnStatus::Completed);
        assert!(!sessions::get(&store, session.id).unwrap().notes_pending);
    }
}

#[test]
fn acp_resumes_without_persisting_replay() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Claude,
        "Claude test".into(),
        None,
    )
    .unwrap();
    let agents = Agents::default();
    for _ in 0..2 {
        agents
            .run(
                &store,
                session.id,
                prompt(false),
                |_| true,
                |kind, root, _, _| fixture(kind, root, "plain"),
            )
            .unwrap();
    }
    let history = sessions::history(&store, session.id).unwrap();
    assert_eq!(history[3].text, "resumed reply");
}

#[test]
fn codex_persists_completed_messages_with_no_deltas() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Thread".into(),
        None,
    )
    .unwrap();
    let (send, receive) = mpsc::channel();
    Agents::default()
        .run(
            &store,
            session.id,
            prompt(false),
            |event| send.send(event).is_ok(),
            |kind, root, _, _| fixture(kind, root, "completed-message"),
        )
        .unwrap();
    let streamed: String = receive
        .try_iter()
        .filter_map(|event| match event {
            AgentEvent::Text { delta, .. } => Some(delta),
            _ => None,
        })
        .collect();
    assert_eq!(streamed, "first reply\nFinal answer.");
    assert_eq!(
        sessions::history(&store, session.id).unwrap()[1].text,
        streamed
    );
}

#[test]
fn approvals_are_scoped_to_the_active_turn_and_answered_once() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    for (kind, scenario, decision, final_text) in [
        (
            RuntimeKind::Codex,
            "approve",
            Decision::AllowOnce,
            "first allowed",
        ),
        (RuntimeKind::Claude, "deny", Decision::Deny, "first denied"),
    ] {
        let session =
            sessions::create(&store, workspace.id, kind, "Approval test".into(), None).unwrap();
        let agents = Agents::default();
        let (send, receive) = mpsc::channel();
        std::thread::scope(|threads| {
            let worker = threads.spawn(|| {
                agents.run(
                    &store,
                    session.id,
                    prompt(false),
                    |event| send.send(event).is_ok(),
                    |kind, root, _, _| fixture(kind, root, scenario),
                )
            });
            assert!(matches!(
                receive.recv_timeout(WAIT).unwrap(),
                AgentEvent::Started { .. }
            ));
            assert!(matches!(
                receive.recv_timeout(WAIT).unwrap(),
                AgentEvent::Text { .. }
            ));
            let AgentEvent::Approval {
                approval_id,
                can_allow,
                ..
            } = receive.recv_timeout(WAIT).unwrap()
            else {
                panic!("Expected an approval request");
            };
            assert!(can_allow);
            assert!(matches!(
                agents.answer(session.id, Uuid::new_v4(), decision),
                Err(Error::NotFound(_))
            ));
            agents.answer(session.id, approval_id, decision).unwrap();
            assert!(agents.answer(session.id, approval_id, decision).is_err());
            assert_eq!(worker.join().unwrap().unwrap(), TurnStatus::Completed);
        });
        assert_eq!(
            sessions::history(&store, session.id).unwrap()[1].text,
            final_text
        );
    }
}

#[test]
fn disallowed_approval_scopes_do_not_offer_acceptance() {
    let temp = TestDirectory::new();
    let path = temp.workspace("workspace");
    let other = temp.workspace("outside");
    let request =
        json!({"method":"item/commandExecution/requestApproval","id":8,"params":{"cwd":other}});
    assert!(
        !Approval::from_request(&request, Path::new(&path))
            .unwrap()
            .can_allow()
    );
    let request = json!({"method":"session/request_permission","id":8,
         "params":{"options":[{"kind":"allow_always","optionId":"always"}]}});
    assert!(
        !Approval::from_request(&request, Path::new(&path))
            .unwrap()
            .can_allow()
    );
    let root = dunce::canonicalize(&path).unwrap();
    let request = json!({"method":"item/fileChange/requestApproval","id":8,"params":{"changes":[
        {"path":"inside.txt", "kind":{"type":"add"}},
        {"path":Path::new(&other).join("outside.txt"), "kind":{"type":"add"}}
    ]}});
    assert!(!Approval::from_request(&request, &root).unwrap().can_allow());
}

#[test]
fn codex_file_creation_obeys_ela_approval_modes_and_deny_rules() {
    use permissions::{PermissionMode, PermissionScope, RuleAction, ToolCategory};

    let temp = TestDirectory::new();
    let store = temp.store();
    let agents = Agents::default();
    for (scenario, mode, decision, written) in [
        (
            "file-approve",
            PermissionMode::Ask,
            Some(Decision::AllowOnce),
            true,
        ),
        (
            "file-deny",
            PermissionMode::Ask,
            Some(Decision::Deny),
            false,
        ),
        (
            "file-auto",
            PermissionMode::Auto,
            Some(Decision::Deny),
            false,
        ),
        ("file-allow-all", PermissionMode::AllowAll, None, true),
        ("file-deny-rule", PermissionMode::AllowAll, None, false),
        ("file-init-read-only", PermissionMode::AllowAll, None, false),
    ] {
        let workspace = workspaces::open(&store, &temp.workspace(scenario)).unwrap();
        let session = sessions::create(
            &store,
            workspace.id,
            RuntimeKind::Codex,
            "Chat".into(),
            None,
        )
        .unwrap();
        let scope = PermissionScope::Session {
            session_id: session.id,
        };
        permissions::set_mode(&store, scope, Some(mode)).unwrap();
        if scenario == "file-deny-rule" {
            permissions::add_rule(
                &store,
                scope,
                RuleAction::Deny,
                ToolCategory::FileWrite,
                Some("approval-fixture.txt".into()),
                None,
            )
            .unwrap();
        }
        let file = workspaces::root(&store, workspace.id)
            .unwrap()
            .join("approval-fixture.txt");
        let shown = std::cell::Cell::new(false);
        let status = agents
            .run(
                &store,
                session.id,
                Prompt {
                    read_only_workspace: scenario == "file-init-read-only",
                    ..prompt(false)
                },
                |event| {
                    if let AgentEvent::Approval {
                        approval_id,
                        can_allow,
                        details,
                        ..
                    } = event
                    {
                        assert!(!file.exists());
                        assert!(can_allow);
                        assert_eq!(details["changes"][0]["path"], "approval-fixture.txt");
                        agents
                            .answer(
                                session.id,
                                approval_id,
                                decision.expect("Unexpected prompt"),
                            )
                            .unwrap();
                        shown.set(true);
                    }
                    true
                },
                |kind, root, _, _| fixture(kind, root, scenario),
            )
            .unwrap();
        assert_eq!(status, TurnStatus::Completed);
        assert_eq!(shown.get(), decision.is_some());
        assert_eq!(file.exists(), written);
        let history = sessions::history(&temp.store(), session.id).unwrap();
        let records: Vec<_> = history[1]
            .trace
            .iter()
            .filter_map(|entry| match entry {
                TraceEntry::Approval { record } => Some(record),
                _ => None,
            })
            .collect();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].target, "approval-fixture.txt");
        assert_eq!(records[0].allowed, written);
        assert_eq!(records[0].automatic, decision.is_none());
    }
}

#[test]
fn codex_refuses_to_prompt_if_the_server_keeps_automatic_review() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Chat".into(),
        None,
    )
    .unwrap();
    let result = Agents::default().run(
        &store,
        session.id,
        prompt(false),
        |_| true,
        |kind, root, _, _| fixture(kind, root, "unexpected-reviewer"),
    );
    assert!(matches!(result, Err(Error::Runtime(message)) if message.contains("did not confirm")));
}

#[test]
fn cancellation_and_runtime_disconnect_record_the_correct_status() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Cancel test".into(),
        None,
    )
    .unwrap();
    let agents = Agents::default();
    let (send, receive) = mpsc::channel();
    let progress_path = store
        .directory()
        .join("sessions")
        .join(format!("{}.progress.json", session.id));
    std::thread::scope(|threads| {
        let worker = threads.spawn(|| {
            agents.run(
                &store,
                session.id,
                prompt(false),
                |event| send.send(event).is_ok(),
                |kind, root, _, _| fixture(kind, root, "cancel"),
            )
        });
        receive.recv_timeout(WAIT).unwrap();
        receive.recv_timeout(WAIT).unwrap();
        let deadline = Instant::now() + WAIT;
        let saved = loop {
            let progress = fs::read(&progress_path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Message>(&bytes).ok());
            if progress.is_some_and(|message| message.text == "first") {
                break true;
            }
            if Instant::now() >= deadline {
                break false;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        let visible_history = sessions::history(&store, session.id);
        assert!(matches!(
            agents.run(
                &store,
                session.id,
                prompt(false),
                |_| true,
                |kind, root, _, _| fixture(kind, root, "plain")
            ),
            Err(Error::Conflict(_))
        ));
        agents.cancel(session.id).unwrap();
        assert_eq!(worker.join().unwrap().unwrap(), TurnStatus::Cancelled);
        assert!(
            saved,
            "The runtime must checkpoint text before the turn finishes."
        );
        assert_eq!(visible_history.unwrap().len(), 1);
        assert!(!progress_path.exists());
    });
    assert!(
        agents
            .run(
                &store,
                session.id,
                prompt(false),
                |_| true,
                |kind, root, _, _| fixture(kind, root, "disconnect")
            )
            .is_err()
    );
    let history = sessions::history(&store, session.id).unwrap();
    assert_eq!(history[1].status, Some(TurnStatus::Cancelled));
    assert_eq!(history[3].status, Some(TurnStatus::Failed));
}

#[test]
fn incomplete_journal_tail_is_recovered_without_losing_the_transcript() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Recover test".into(),
        None,
    )
    .unwrap();
    let agents = Agents::default();
    agents
        .run(
            &store,
            session.id,
            prompt(false),
            |_| true,
            |kind, root, _, _| fixture(kind, root, "plain"),
        )
        .unwrap();
    let path = store
        .directory()
        .join("sessions")
        .join(format!("{}.jsonl", session.id));
    fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"{\"turnId\":")
        .unwrap();
    assert_eq!(sessions::history(&store, session.id).unwrap().len(), 2);
    agents
        .run(
            &store,
            session.id,
            prompt(false),
            |_| true,
            |kind, root, _, _| fixture(kind, root, "plain"),
        )
        .unwrap();
    assert_eq!(sessions::history(&store, session.id).unwrap().len(), 4);
}
