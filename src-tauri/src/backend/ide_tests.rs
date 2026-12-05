use std::{fs, path::Path, time::{Duration, Instant}};

use serde_json::json;
use uuid::Uuid;

use super::{error::Error, files, git, process, tests::TestDirectory, workspaces};

#[test]
fn project_references_resolve_folders_and_exact_lines() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("project references");
    let root = Path::new(&folder);
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join(".gitignore"), "src/generated.rs\ndist/\n").unwrap();
    fs::write(root.join("src/main.rs"), "first\nsecond\nthird\nfourth").unwrap();
    fs::write(root.join("src/generated.rs"), "generated fixture").unwrap();
    fs::write(root.join("src/.env"), "SECRET=fixture").unwrap();
    fs::create_dir(root.join("empty folder")).unwrap();
    fs::write(root.join("src/ChatView.tsx"), "fixture").unwrap();
    fs::write(root.join("src/Open-PGP.md"), "fixture").unwrap();
    fs::create_dir_all(root.join("dist/assets")).unwrap();
    fs::write(root.join("dist/assets/build-entry.js"), "export const entry = 1;").unwrap();
    for number in 0..50 {
        fs::write(root.join(format!("dist/assets/chunk-{number:02}.js")), "").unwrap();
    }
    let index = files::ReferenceIndex::default();
    let exact = index.find(root, "dist/assets/build-entry.js", 24);
    assert_eq!(serde_json::to_value(&exact.items[0]).unwrap(), json!({"path":"dist/assets/build-entry.js","directory":false}));
    let deadline = Instant::now() + Duration::from_secs(5);
    while index.find(root, "", 0).indexing {
        assert!(Instant::now() < deadline, "index did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
    let find = |query| serde_json::to_value(index.find(root, query, 24).items).unwrap();
    let suggestions = find("src");
    assert!(
        suggestions
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry == &json!({"path":"src","directory":true}))
    );
    assert!(!suggestions.to_string().contains(".env"));
    assert!(suggestions.to_string().contains("generated.rs"));
    let empty = find("empty");
    assert_eq!(empty, json!([{"path":"empty folder","directory":true}]));
    let file = find("view chat");
    assert_eq!(file, json!([{"path":"src/ChatView.tsx","directory":false}]));
    assert_eq!(find("ctvw"), file);
    let pgp = json!([{"path":"src/Open-PGP.md","directory":false}]);
    assert_eq!(find("OpenGPG"), pgp);
    assert_eq!(find("openpgp"), pgp);
    assert_eq!(find("build-entry"), json!([{"path":"dist/assets/build-entry.js","directory":false}]));
    let first = index.find(root, "chunk-", 24);
    assert_eq!(first.items.len(), 24);
    assert!(first.has_more);
    let all = index.find(root, "chunk-", 72);
    assert_eq!(all.items.len(), 50);
    assert!(!all.has_more);
    assert!(index.find(root, "", 0).watching);
    fs::write(root.join("dist/assets/extra-added.js"), "").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while index.find(root, "extra-added", 24).items.is_empty() {
        assert!(Instant::now() < deadline, "index did not refresh");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(find("extra-added"), json!([{"path":"dist/assets/extra-added.js","directory":false}]));
    fs::rename(root.join("dist/assets/extra-added.js"), root.join("dist/assets/renamed-entry.js")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while index.find(root, "renamed-entry", 24).items.is_empty()
        || !index.find(root, "extra-added", 24).items.is_empty()
    {
        assert!(Instant::now() < deadline, "index did not reconcile rename");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(index.find(root, "", 0).progress, Some(100));
    fs::rename(root.join("dist/assets"), root.join("dist/bundle")).unwrap();
    let updated = json!([{"path":"dist/bundle/build-entry.js","directory":false}]);
    let deadline = Instant::now() + Duration::from_secs(5);
    while find("build-entry") != updated {
        assert!(Instant::now() < deadline, "index did not update the renamed folder's children");
        std::thread::sleep(Duration::from_millis(10));
    }
    let lines = files::reference_context(root, "src/main.rs", Some(2), Some(3))
        .unwrap()
        .unwrap();
    let files::ReferencePayload::Text(lines) = lines else { panic!("expected text lines") };
    assert_eq!(
        lines,
        "Project file: src/main.rs, lines 2–3\n\nsecond\nthird"
    );
    let directory = files::reference_context(root, "src", None, None)
        .unwrap()
        .unwrap();
    let files::ReferencePayload::Text(directory) = directory else { panic!("expected folder listing") };
    assert!(directory.contains("src/main.rs"));
    assert!(!directory.contains(".env"));
    assert!(directory.contains("generated.rs"));
    assert!(files::reference_context(root, "src/main.rs", Some(3), Some(9)).is_err());
    assert!(files::reference_context(root, "src/.env", None, None).is_err());
    assert!(files::reference_context(root, "../other", None, None).is_err());
}

#[test]
fn project_references_route_media_and_preview_large_or_binary_files() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("reference media");
    let root = Path::new(&folder);
    fs::write(root.join("32x32.png"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
    fs::write(root.join("document.pdf"), b"%PDF-1.4 fixture").unwrap();
    fs::write(root.join("package.bin"), b"\0\x80\xff").unwrap();
    let png = files::reference_context(root, "32x32.png", None, None).unwrap().unwrap();
    assert_eq!(serde_json::to_value(png).unwrap()["mimeType"], "image/png");
    let pdf = files::reference_context(root, "document.pdf", None, None).unwrap().unwrap();
    assert_eq!(serde_json::to_value(pdf).unwrap()["mimeType"], "application/pdf");
    let unsupported = files::reference_context(root, "package.bin", None, None).unwrap().unwrap();
    assert!(matches!(unsupported, files::ReferencePayload::Text(text) if text.contains("File contents were not included")));
    assert!(files::reference_context(root, "32x32.png", Some(1), None).is_err());
    fs::write(root.join("large.txt"), format!("{}\nlast line", "long line\n".repeat(500_000))).unwrap();
    let preview = files::reference_context(root, "large.txt", None, None).unwrap().unwrap();
    assert!(matches!(preview, files::ReferencePayload::Text(text) if text.contains("Preview truncated") && text.len() < 33_000));
    let tail = files::reference_context(root, "large.txt", Some(500_002), None).unwrap().unwrap();
    assert!(matches!(tail, files::ReferencePayload::Text(text) if text.ends_with("last line")));
}

#[test]
fn git_push_sends_only_the_reviewed_branch_and_sets_upstream() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("local");
    let remote = temp.workspace("remote");
    let root = Path::new(&folder);
    let remote_path = Path::new(&remote);
    git_fixture(remote_path, &["init", "--bare", "-q"]);
    git_fixture(root, &["init", "-qb", "main"]);
    git_fixture(root, &["config", "user.name", "Ela Test"]);
    git_fixture(root, &["config", "user.email", "ela@example.test"]);
    git_fixture(root, &["config", "commit.gpgsign", "false"]);
    fs::write(root.join("note.txt"), "fixture").unwrap();
    git::set_staged(root, &["note.txt".into()], true).unwrap();
    let commit = git::commit(root, "Add fixture note").unwrap();
    assert!(git::push_target(root).unwrap().is_none());
    git_fixture(root, &["branch", "keep-local"]);
    git_fixture(root, &["remote", "add", "origin", &remote]);
    git_fixture(
        root,
        &["config", "remote.origin.push", "refs/heads/*:refs/heads/*"],
    );
    let target = git::push_target(root).unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(&target).unwrap(),
        json!({
            "branch":"main","remote":"origin","remoteBranch":"main","hasUpstream":false
        })
    );
    git::push(root, &target).unwrap();
    let branches = git::branches(remote_path).unwrap();
    assert_eq!(branches.len(), 1);
    assert_eq!(branches[0].name, "main");
    assert_eq!(branches[0].commit, commit.id);
    assert!(matches!(git::push(root, &target), Err(Error::Conflict(_))));
    let upstream = git::push_target(root).unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(&upstream).unwrap()["hasUpstream"],
        true
    );
    assert_eq!(serde_json::to_value(&upstream).unwrap()["ahead"], 0);
    assert_eq!(serde_json::to_value(&upstream).unwrap()["behind"], 0);
    git_fixture(root, &["mv", "note.txt", "renamed.txt"]);
    let diff = git::diff(
        root,
        git::DiffKind::Staged,
        Some("renamed.txt"),
        Some("note.txt"),
    )
    .unwrap();
    assert!(diff.text.contains("rename from note.txt"));
    assert!(diff.text.contains("rename to renamed.txt"));
    fs::write(root.join("renamed.txt"), "unstaged revision").unwrap();
    let staged = git::file_context(root, git::DiffKind::Staged, "renamed.txt")
        .unwrap()
        .unwrap();
    let worktree = git::file_context(root, git::DiffKind::Worktree, "renamed.txt")
        .unwrap()
        .unwrap();
    assert!(staged.ends_with("fixture"));
    assert!(worktree.ends_with("unstaged revision"));

    git::commit(root, "Rename note").unwrap();
    let ahead = git::push_target(root).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&ahead).unwrap()["ahead"], 1);
    let other = temp.workspace("other clone");
    git_fixture(Path::new(&other), &["clone", "-qb", "main", &remote, "."]);
    git_fixture(Path::new(&other), &["config", "user.name", "Ela Test"]);
    git_fixture(Path::new(&other), &["config", "user.email", "ela@example.test"]);
    git_fixture(Path::new(&other), &["config", "commit.gpgsign", "false"]);
    fs::write(Path::new(&other).join("other.txt"), "Other commit\n").unwrap();
    git::set_staged(Path::new(&other), &["other.txt".into()], true).unwrap();
    git::commit(Path::new(&other), "Add remote note").unwrap();
    git_fixture(Path::new(&other), &["push", "-q", "origin", "main"]);
    assert!(matches!(git::push(root, &ahead), Err(Error::Runtime(message)) if message.contains("integrate")));
}

#[test]
fn git_commit_context_prefers_the_index_and_can_use_unstaged_changes() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("commit context");
    let root = Path::new(&folder);
    git_fixture(root, &["init", "-qb", "main"]);
    fs::write(root.join(".env"), "SECRET=private-fixture\n").unwrap();
    fs::write(root.join("note.txt"), "new note\n").unwrap();
    let unstaged = serde_json::to_value(git::commit_context(root).unwrap()).unwrap();
    assert_eq!(unstaged["scope"], "working tree");
    assert_eq!(unstaged["files"], json!([["note.txt", "?"]]));
    assert!(unstaged["diff"].as_str().unwrap().contains("+new note"));
    assert_eq!(unstaged["truncated"], true);
    assert!(!unstaged.to_string().contains("private-fixture"));

    git::set_staged(root, &["note.txt".into()], true).unwrap();
    fs::write(root.join("note.txt"), "unstaged revision\n").unwrap();
    let staged = serde_json::to_value(git::commit_context(root).unwrap()).unwrap();
    assert_eq!(staged["scope"], "staged");
    assert_eq!(staged["files"], json!([["note.txt", "A"]]));
    assert!(staged["diff"].as_str().unwrap().contains("+new note"));
    assert!(!staged.to_string().contains("unstaged revision"));
}

#[test]
fn git_stage_all_stages_additions_edits_and_deletions_within_the_workspace() {
    let temp = TestDirectory::new();
    let folder = temp.workspace("stage all");
    let root = Path::new(&folder);
    git_fixture(root, &["init", "-qb", "main"]);
    git_fixture(root, &["config", "user.name", "Ela Test"]);
    git_fixture(root, &["config", "user.email", "ela@example.test"]);
    git_fixture(root, &["config", "commit.gpgsign", "false"]);
    fs::create_dir(root.join("project")).unwrap();
    fs::write(root.join(".gitignore"), "*.ignore\n").unwrap();
    fs::write(root.join("project/edit.txt"), "before\n").unwrap();
    fs::write(root.join("project/delete.txt"), "delete\n").unwrap();
    git::stage_all(root).unwrap();
    git::commit(root, "Seed repository").unwrap();

    fs::write(root.join("project/edit.txt"), "after\n").unwrap();
    fs::remove_file(root.join("project/delete.txt")).unwrap();
    fs::write(root.join("project/new.txt"), "new\n").unwrap();
    fs::write(root.join("project/local.ignore"), "ignored\n").unwrap();
    fs::write(root.join("outside.txt"), "outside the workspace\n").unwrap();
    git::stage_all(&root.join("project")).unwrap();

    let changes = git::status(root).unwrap();
    let staged: Vec<_> = changes.iter()
        .filter(|change| !matches!(change.index, ' ' | '?'))
        .map(|change| (change.path.as_str(), change.index))
        .collect();
    assert_eq!(staged, [("project/delete.txt", 'D'), ("project/edit.txt", 'M'), ("project/new.txt", 'A')]);
    assert!(changes.iter().any(|change| change.path == "outside.txt" && change.index == '?'));
    assert!(!changes.iter().any(|change| change.path.ends_with(".ignore")));
}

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
        git::diff(&sub, git::DiffKind::Staged, None, None)
            .unwrap()
            .text
            .contains("rename")
    );
    let diff = git::diff(&sub, git::DiffKind::Worktree, None, None).unwrap();
    assert!(diff.text.contains("+after"));
    assert!(!diff.text.contains("changed outside"));
    assert!(
        git::diff(&sub, git::DiffKind::Untracked, Some("new.txt"), None)
            .unwrap()
            .text
            .contains("+untracked fixture")
    );
    assert!(matches!(
        git::diff(&sub, git::DiffKind::Worktree, Some("../outside.txt"), None),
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
