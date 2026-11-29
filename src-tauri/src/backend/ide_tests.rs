use std::{fs, path::Path};

use serde_json::json;
use uuid::Uuid;

use super::{error::Error, files, git, process, tests::TestDirectory, workspaces};

#[test]
fn git_local_commands_commit_only_the_index_and_manage_branches_and_worktrees() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("seed repository");
    let root = Path::new(&folder);
    git_fixture(root, &["init", "-qb", "main"]);
    git_fixture(root, &["config", "user.name", "Ela Test"]);
    git_fixture(root, &["config", "user.email", "ela@example.test"]);
    git_fixture(root, &["config", "commit.gpgsign", "false"]);
    fs::write(root.join("initial.txt"), "first").unwrap();
    let changes = git::set_staged(root, &["initial.txt".into()], true).unwrap();
    assert_eq!(changes[0].index, 'A');
    let changes = git::set_staged(root, &["initial.txt".into()], false).unwrap();
    assert_eq!(changes[0].index, '?');
    assert_eq!(
        fs::read_to_string(root.join("initial.txt")).unwrap(),
        "first"
    );
    git::set_staged(root, &["initial.txt".into()], true).unwrap();
    assert!(matches!(
        git::set_staged(root, &["../other".into()], true),
        Err(Error::InvalidInput(_))
    ));
    fs::write(root.join("untracked.txt"), "separate").unwrap();
    let commit = git::commit(root, "Fixture initial commit").unwrap();
    assert_eq!(commit.id.len(), 40);
    assert_eq!(git::status(root).unwrap()[0].path, "untracked.txt");
    assert!(
        git::branches(root)
            .unwrap()
            .iter()
            .any(|branch| branch.current && branch.commit == commit.id)
    );

    git::edit_branch(
        root,
        git::BranchEdit::Create {
            name: "feature/demo".into(),
        },
    )
    .unwrap();
    git::edit_branch(
        root,
        git::BranchEdit::Switch {
            name: "feature/demo".into(),
        },
    )
    .unwrap();
    let branches = git::edit_branch(
        root,
        git::BranchEdit::Rename {
            old: "feature/demo".into(),
            new: "feature/renamed".into(),
        },
    )
    .unwrap();
    assert!(
        branches
            .iter()
            .any(|branch| branch.name == "feature/renamed" && branch.current)
    );
    assert!(
        git::edit_branch(
            root,
            git::BranchEdit::Delete {
                name: "feature/renamed".into()
            }
        )
        .is_err()
    );
    git::edit_branch(
        root,
        git::BranchEdit::Switch {
            name: "main".into(),
        },
    )
    .unwrap();
    git::edit_branch(
        root,
        git::BranchEdit::Delete {
            name: "feature/renamed".into(),
        },
    )
    .unwrap();
    assert!(matches!(
        git::edit_branch(
            root,
            git::BranchEdit::Create {
                name: "--force".into()
            }
        ),
        Err(Error::InvalidInput(_))
    ));
    fs::create_dir(root.join("nested")).unwrap();
    assert!(matches!(
        git::commit(&root.join("nested"), "Outside scope"),
        Err(Error::InvalidInput(_))
    ));

    let target = temp.0.join("linked worktree");
    let tree =
        git::create_worktree(root, target.to_str().unwrap(), "feature/linked", true).unwrap();
    assert_eq!(tree.branch.as_deref(), Some("feature/linked"));
    assert_eq!(tree.head.as_deref(), Some(commit.id.as_str()));
    assert_eq!(git::worktrees(root).unwrap().len(), 2);
    assert_eq!(
        fs::read_to_string(target.join("initial.txt")).unwrap(),
        "first"
    );
    fs::write(target.join("dirty.txt"), "keep").unwrap();
    assert!(git::remove_worktree(root, target.to_str().unwrap()).is_err());
    assert!(target.join("dirty.txt").exists());
    fs::remove_file(target.join("dirty.txt")).unwrap();
    assert_eq!(
        git::remove_worktree(root, target.to_str().unwrap())
            .unwrap()
            .len(),
        1
    );
    assert!(!target.exists());
}

#[test]
fn frontend_contract_preserves_stream_and_scope_fields() {
    use super::{
        agents::{AgentEvent, Prompt},
        memory::Scope,
        sessions::RuntimeKind,
    };

    let id = Uuid::new_v4();
    let scope: Scope =
        serde_json::from_value(json!({"type":"workspace", "workspaceId":id})).unwrap();
    assert!(matches!(scope, Scope::Workspace { workspace_id } if workspace_id == id));
    let prompt: Prompt =
        serde_json::from_value(json!({"text":"hello", "includeGlobalMemory":true})).unwrap();
    assert!(prompt.include_global_memory);
    assert!(!prompt.include_workspace_memory);
    let runtime: RuntimeKind = serde_json::from_value(json!("openCode")).unwrap();
    assert_eq!(runtime, RuntimeKind::OpenCode);
    let event = serde_json::to_value(AgentEvent::ApprovalClosed {
        turn_id: id,
        approval_id: id,
        record: None,
    })
    .unwrap();
    assert_eq!(
        event,
        json!({"type":"approvalClosed", "turnId":id, "approvalId":id, "record":null})
    );
    let error = serde_json::to_value(Error::Conflict("stale")).unwrap();
    assert_eq!(error, json!({"code":"conflict", "message":"stale"}));
}

#[test]
fn workspace_files_reject_traversal_and_stale_writes() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let root = temp.workspace("workspace");
    let workspace = workspaces::open(&store, &root).unwrap();
    let root = Path::new(&root);
    fs::write(temp.0.join("outside.txt"), "outside").unwrap();
    fs::write(root.join("binary.dat"), [0, 1, 2]).unwrap();
    fs::write(root.join("bad-utf8.dat"), [0xff]).unwrap();
    for path in [
        "",
        "../outside.txt",
        ".git/config",
        "thing:stream",
        "binary.dat",
        "bad-utf8.dat",
    ] {
        assert!(
            matches!(files::read(root, path), Err(Error::InvalidInput(_))),
            "{path}"
        );
    }
    assert!(matches!(
        files::write(&store, workspace.id, "../outside.txt", "bad".into(), None),
        Err(Error::InvalidInput(_))
    ));

    let created = files::write(
        &store,
        workspace.id,
        "text file.txt",
        "hello\n".into(),
        None,
    )
    .unwrap();
    assert_eq!(
        files::read(root, "text file.txt").unwrap().revision,
        created.revision
    );
    assert!(matches!(
        files::write(
            &store,
            workspace.id,
            "text file.txt",
            "duplicate".into(),
            None
        ),
        Err(Error::Conflict(_))
    ));
    let updated = files::write(
        &store,
        workspace.id,
        "text file.txt",
        "updated\n".into(),
        Some(&created.revision),
    )
    .unwrap();
    assert_ne!(created.revision, updated.revision);
    assert!(matches!(
        files::write(
            &store,
            workspace.id,
            "text file.txt",
            "stale".into(),
            Some(&created.revision)
        ),
        Err(Error::Conflict(_))
    ));
    fs::remove_file(root.join("text file.txt")).unwrap();
    assert!(matches!(
        files::write(
            &store,
            workspace.id,
            "text file.txt",
            "stale".into(),
            Some(&updated.revision)
        ),
        Err(Error::Conflict(_))
    ));
    assert_eq!(
        fs::read_to_string(temp.0.join("outside.txt")).unwrap(),
        "outside"
    );
}

#[cfg(unix)]
#[test]
fn workspace_file_paths_cannot_follow_a_link_outside_the_root() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let root = temp.workspace("workspace");
    let outside = temp.workspace("outside");
    let workspace = workspaces::open(&store, &root).unwrap();
    let root = Path::new(&root);
    fs::write(Path::new(&outside).join("notes"), "outside").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
    assert!(matches!(
        files::read(root, "link/notes"),
        Err(Error::InvalidInput(_))
    ));
    assert!(matches!(
        files::write(&store, workspace.id, "link/new.txt", "outside".into(), None),
        Err(Error::InvalidInput(_))
    ));
}

fn git_fixture(root: &Path, args: &[&str]) {
    let mut command = process::command("git", root).unwrap();
    command.args([
        "-c",
        "user.name=Ela Test",
        "-c",
        "user.email=ela@example.test",
        "-c",
        "core.autocrlf=false",
    ]);
    command.args(args);
    let result = command.output().unwrap();
    assert!(
        result.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn ripgrep_respects_ignore_rules_and_treats_queries_as_literal() {
    let temp = TestDirectory::new();
    let root = temp.workspace("workspace");
    let root = Path::new(&root);
    git_fixture(root, &["init", "-q"]);
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    fs::write(root.join("ignored.txt"), "example [a]\n").unwrap();
    fs::write(root.join("source.txt"), "example a\nexample [a]\n").unwrap();
    let list = files::list(root, None, 0).unwrap();
    assert!(list.items.iter().any(|path| path == "source.txt"));
    assert!(
        !list
            .items
            .iter()
            .any(|path| path == "ignored.txt" || path.starts_with(".git/"))
    );
    assert!(!list.truncated);
    let result = files::search(root, "[a]").unwrap();
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].path, "source.txt");
    assert_eq!(result.items[0].line, 2);
    assert_eq!(result.items[0].text, "example [a]");
    assert!(files::search(root, "no matches").unwrap().items.is_empty());
    assert!(matches!(
        files::search(root, " "),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
fn git_status_and_diffs_respect_workspace_boundaries() {
    let temp = TestDirectory::new();
    let root = temp.workspace("repository");
    let root = Path::new(&root);
    git_fixture(root, &["init", "-q"]);
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("original name.txt"), "rename fixture\n").unwrap();
    fs::write(sub.join("updating.txt"), "before\n").unwrap();
    fs::write(root.join("outside.txt"), "outside\n").unwrap();
    git_fixture(root, &["add", "."]);
    git_fixture(root, &["commit", "-qm", "Fixture"]);
    git_fixture(root, &["mv", "sub/original name.txt", "sub/new name.txt"]);
    fs::write(sub.join("updating.txt"), "after\n").unwrap();
    fs::write(sub.join("new.txt"), "untracked fixture\n").unwrap();
    fs::write(sub.join("untracked.bin"), [0, 4, 9]).unwrap();
    fs::write(root.join("outside.txt"), "changed outside\n").unwrap();

    let status = git::status(&sub).unwrap();
    assert!(status.iter().any(|change| change.index == 'R'
        && change.path == "new name.txt"
        && change.original_path.as_deref() == Some("original name.txt")));
    assert!(
        status
            .iter()
            .any(|change| change.worktree == 'M' && change.path == "updating.txt")
    );
    assert!(
        status
            .iter()
            .any(|change| change.index == '?' && change.path == "new.txt")
    );
    assert!(!status.iter().any(|change| change.path == "outside.txt"));
    let summary = serde_json::to_value(git::summary(&sub).unwrap()).unwrap();
    assert_eq!(summary["added"], 2);
    assert_eq!(summary["removed"], 1);
    assert_eq!(summary["partial"], false);
    let summary_changes = summary["changes"].as_array().unwrap();
    assert_eq!(summary_changes.len(), 4);
    for (path, added, removed, binary) in [
        ("new.txt", 1, 0, false),
        ("new name.txt", 0, 0, false),
        ("updating.txt", 1, 1, false),
        ("untracked.bin", 0, 0, true),
    ] {
        let change = summary_changes
            .iter()
            .find(|change| change["path"] == path)
            .unwrap();
        assert_eq!(
            change["lines"],
            serde_json::json!({ "added": added, "removed": removed, "binary": binary })
        );
    }
    assert!(
        git::diff(&sub, git::DiffKind::Staged, None)
            .unwrap()
            .text
            .contains("rename")
    );
    let diff = git::diff(&sub, git::DiffKind::Worktree, None).unwrap();
    assert!(diff.text.contains("+after"));
    assert!(!diff.text.contains("changed outside"));
    assert!(
        git::diff(&sub, git::DiffKind::Untracked, Some("new.txt"))
            .unwrap()
            .text
            .contains("+untracked fixture")
    );
    assert!(matches!(
        git::diff(&sub, git::DiffKind::Worktree, Some("../outside.txt")),
        Err(Error::InvalidInput(_))
    ));
}

#[cfg(windows)]
#[test]
fn native_workspace_watcher_reports_a_change() {
    use super::watch::{WatchEvent, Watches};
    use std::{path::PathBuf, sync::mpsc, time::Duration};
    use uuid::Uuid;

    let temp = TestDirectory::new();
    let root = PathBuf::from(temp.workspace("watched"));
    let service = Watches::default();
    let workspace_id = Uuid::new_v4();
    let (send, receive) = mpsc::channel();
    let id = service
        .start(root.clone(), workspace_id, move |event| {
            send.send(event).is_ok()
        })
        .unwrap();
    fs::write(root.join("trigger.txt"), "test").unwrap();
    let event = receive.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        matches!(event, WatchEvent::Changed { workspace_id: observed } if observed == workspace_id)
    );
    service.stop(id);
}
