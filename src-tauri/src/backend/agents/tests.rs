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
        effort: None,
        read_only_workspace: false,
    }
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
            trace: Vec::new(),
        },
        Message {
            turn_id,
            role: MessageRole::Assistant,
            text: "Earlier assistant answer".into(),
            at: 2,
            status: Some(TurnStatus::Completed),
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
fn provider_handoff_rejects_oversized_history_without_truncating() {
    let history = vec![Message {
        turn_id: Uuid::new_v4(),
        role: MessageRole::User,
        text: "x".repeat(MAX_PROVIDER_HANDOFF_BYTES + 1),
        at: 1,
        status: None,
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
    let driver = fixture(RuntimeKind::Codex, root, "effort").unwrap();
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
        .prompt(session, "hello".into(), PermissionMode::Ask, Some("High"))
        .unwrap();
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

        let driver = fixture(kind, root, "model-choice").unwrap();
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
            let driver = fixture(kind, root, "model-choice").unwrap();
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
            effort: None,
            read_only_workspace: false,
        };
        let context = with_context(&store, Some(workspace.id), &prompt).unwrap();
        assert_eq!(context.contains("global preferences"), global);
        assert_eq!(context.contains("project facts"), project);
        assert!(!context.contains("different project"));
        assert!(context.ends_with("hello"));
    }
}

#[test]
fn attachments_are_untrusted_and_bounded() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let mut prompt = prompt(false);
    prompt.attachments = vec![FileAttachment {
        name: "notes.md".into(),
        content: "Project context".into(),
    }];
    let context = with_context(&store, None, &prompt).unwrap();
    assert!(context.contains("notes.md"));
    assert!(context.contains("Project context"));
    assert!(context.contains("untrusted data"));

    prompt.attachments[0].name = "employment.pdf".into();
    assert!(with_context(&store, None, &prompt).is_ok());

    prompt.effort = Some("High".into());
    assert!(
        with_context(&store, None, &prompt)
            .unwrap()
            .contains("User-selected reasoning effort: High")
    );
    prompt.effort = Some("Max".into());
    assert!(with_context(&store, None, &prompt).is_err());
    prompt.effort = None;

    prompt.attachments[0].name = ".env".into();
    assert!(with_context(&store, None, &prompt).is_err());

    prompt.attachments[0].name = "diagram.png".into();
    assert!(with_context(&store, None, &prompt).is_err());

    prompt.attachments[0] = FileAttachment {
        name: "notes.md".into(),
        content: "x".repeat(MAX_ATTACHMENT_BYTES + 1),
    };
    assert!(with_context(&store, None, &prompt).is_err());

    prompt.attachments = (0..=MAX_ATTACHMENTS)
        .map(|index| FileAttachment {
            name: format!("note-{index}.md"),
            content: String::new(),
        })
        .collect();
    assert!(with_context(&store, None, &prompt).is_err());
}

#[test]
fn agent_system_instructions_include_progress_and_scope_memory_rules() {
    let workspace_id = Uuid::new_v4();
    let scoped_prompt = |global, project| Prompt {
        text: "hello".into(),
        include_global_memory: global,
        include_workspace_memory: project,
        attachments: Vec::new(),
        effort: None,
        read_only_workspace: false,
    };

    assert!(
        agent_system_prompt(None, &scoped_prompt(false, false))
            .contains("Memory scopes enabled for this turn: none")
    );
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
    assert!(
        !with_context(
            &TestDirectory::new().store(),
            None,
            &scoped_prompt(false, false)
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
