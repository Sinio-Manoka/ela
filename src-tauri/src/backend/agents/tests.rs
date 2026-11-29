use std::{fs, io::Write, path::Path, sync::mpsc, time::Duration};

use serde_json::json;
use uuid::Uuid;

use super::*;
use crate::backend::{
    memory::Scope,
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

    for scenario in ["profile", "profile", "model-mismatch"] {
        let result = agents.run(
            &temp.store(),
            session.id,
            prompt(false),
            |_| true,
            |kind, root, provider_id| {
                assert_eq!(provider_id, Some(profile.id));
                let binding = providers.bind(provider_id.unwrap(), kind)?;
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
            .provider_id,
        Some(profile.id)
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
        };
        let context = with_context(&store, workspace.id, &prompt).unwrap();
        assert_eq!(context.contains("global preferences"), global);
        assert_eq!(context.contains("project facts"), project);
        assert!(!context.contains("different project"));
        assert!(context.ends_with("hello"));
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
            |kind, root, _| fixture(kind, root, "memory"),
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
            |kind, root, _| fixture(kind, root, "plain"),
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
                |kind, root, _| fixture(kind, root, "plain"),
            )
            .unwrap();
    }
    let history = sessions::history(&store, session.id).unwrap();
    assert_eq!(history[3].text, "resumed reply");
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
                    |kind, root, _| fixture(kind, root, scenario),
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
    std::thread::scope(|threads| {
        let worker = threads.spawn(|| {
            agents.run(
                &store,
                session.id,
                prompt(false),
                |event| send.send(event).is_ok(),
                |kind, root, _| fixture(kind, root, "cancel"),
            )
        });
        receive.recv_timeout(WAIT).unwrap();
        receive.recv_timeout(WAIT).unwrap();
        assert!(matches!(
            agents.run(
                &store,
                session.id,
                prompt(false),
                |_| true,
                |kind, root, _| fixture(kind, root, "plain")
            ),
            Err(Error::Conflict(_))
        ));
        agents.cancel(session.id).unwrap();
        assert_eq!(worker.join().unwrap().unwrap(), TurnStatus::Cancelled);
    });
    assert!(
        agents
            .run(
                &store,
                session.id,
                prompt(false),
                |_| true,
                |kind, root, _| fixture(kind, root, "disconnect")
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
            |kind, root, _| fixture(kind, root, "plain"),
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
            |kind, root, _| fixture(kind, root, "plain"),
        )
        .unwrap();
    assert_eq!(sessions::history(&store, session.id).unwrap().len(), 4);
}
