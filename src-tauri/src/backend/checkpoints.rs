use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    process,
    store::Store,
};

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    ".turbo",
    ".venv",
    "__pycache__",
];
const MAX_FALLBACK_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_FALLBACK_FILES: usize = 2_000;

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CheckpointRecord {
    Git {
        tree: String,
        #[serde(default)]
        context_revision: u64,
    },
    Snapshot {
        files: Vec<String>,
        #[serde(default)]
        context_revision: u64,
    },
}

fn session_dir(store: &Store, session_id: Uuid) -> PathBuf {
    store
        .directory()
        .join("checkpoints")
        .join(session_id.to_string())
}

fn turn_meta_path(store: &Store, session_id: Uuid, turn_id: Uuid) -> PathBuf {
    session_dir(store, session_id).join(format!("{turn_id}.json"))
}

fn turn_files_dir(store: &Store, session_id: Uuid, turn_id: Uuid) -> PathBuf {
    session_dir(store, session_id).join(format!("{turn_id}-files"))
}

fn is_git_worktree(root: &Path) -> bool {
    let Ok(mut cmd) = process::command("git", root) else {
        return false;
    };
    cmd.args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .map(|out| out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "true")
        .unwrap_or(false)
}

fn git_with_temp_index(root: &Path, index_path: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let mut cmd = process::command("git", root)?;
    cmd.env("GIT_INDEX_FILE", index_path);
    cmd.args(args);
    let output = cmd.output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(Error::Runtime(if stderr.is_empty() {
            format!("git {} failed.", args.join(" "))
        } else {
            stderr
        }));
    }
    Ok(output.stdout)
}

/// Captures a pre-turn workspace checkpoint without touching git history or `.git/index`.
pub(super) fn capture(
    store: &Store,
    root: &Path,
    session_id: Uuid,
    turn_id: Uuid,
    context_revision: u64,
) -> Result<()> {
    let dir = session_dir(store, session_id);
    fs::create_dir_all(&dir)?;

    let record = if is_git_worktree(root) {
        let temp_index = dir.join(format!("idx-{}.tmp", Uuid::new_v4()));
        let capture_result = (|| -> Result<String> {
            git_with_temp_index(root, &temp_index, &["add", "-A"])?;
            let tree_bytes = git_with_temp_index(root, &temp_index, &["write-tree"])?;
            let tree = String::from_utf8_lossy(&tree_bytes).trim().to_owned();
            if tree.is_empty() {
                return Err(Error::Runtime(
                    "git write-tree returned an empty tree.".into(),
                ));
            }
            Ok(tree)
        })();
        let _ = fs::remove_file(&temp_index);
        CheckpointRecord::Git {
            tree: capture_result?,
            context_revision,
        }
    } else {
        let files_dir = turn_files_dir(store, session_id, turn_id);
        fs::create_dir_all(&files_dir)?;
        let mut relative_paths = Vec::new();
        collect_files(root, root, &mut relative_paths)?;
        for rel in &relative_paths {
            let src = root.join(rel);
            let dst = files_dir.join(rel);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)?;
            }
            let _ = fs::copy(&src, &dst);
        }
        CheckpointRecord::Snapshot {
            files: relative_paths,
            context_revision,
        }
    };

    let bytes = serde_json::to_vec(&record)?;
    fs::write(turn_meta_path(store, session_id, turn_id), bytes)?;
    Ok(())
}

/// Restores the workspace to the exact state captured before `turn_id`.
/// Returns `Ok(true)` if a checkpoint existed and was restored, or `Ok(false)` if none existed.
pub(super) fn restore(
    store: &Store,
    root: &Path,
    session_id: Uuid,
    turn_id: Uuid,
    context_revision: u64,
) -> Result<bool> {
    let meta_path = turn_meta_path(store, session_id, turn_id);
    let raw = match fs::read(&meta_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let record: CheckpointRecord = serde_json::from_slice(&raw)?;
    let checkpoint_revision = match &record {
        CheckpointRecord::Git {
            context_revision, ..
        }
        | CheckpointRecord::Snapshot {
            context_revision, ..
        } => *context_revision,
    };
    if checkpoint_revision != context_revision {
        return Ok(false);
    }

    match record {
        CheckpointRecord::Git { tree, .. } => {
            let dir = session_dir(store, session_id);
            fs::create_dir_all(&dir)?;
            let temp_index = dir.join(format!("idx-restore-{}.tmp", Uuid::new_v4()));
            let restore_result = (|| -> Result<()> {
                // 1. Load checkpoint tree into temp index and reset tracked files in working tree.
                git_with_temp_index(root, &temp_index, &["read-tree", "--reset", "-u", &tree])?;
                // 2. Find any files created after the checkpoint (untracked relative to temp index).
                let others = git_with_temp_index(
                    root,
                    &temp_index,
                    &["ls-files", "--others", "--exclude-standard", "-z"],
                )?;
                for entry in others.split(|b| *b == 0) {
                    if entry.is_empty() {
                        continue;
                    }
                    let rel = String::from_utf8_lossy(entry);
                    let full = root.join(rel.as_ref());
                    if full.starts_with(root) && full.is_file() {
                        let _ = fs::remove_file(&full);
                        prune_empty_parents(root, full.parent());
                    }
                }
                Ok(())
            })();
            let _ = fs::remove_file(&temp_index);
            restore_result?;
            Ok(true)
        }
        CheckpointRecord::Snapshot { files, .. } => {
            let files_dir = turn_files_dir(store, session_id, turn_id);
            let saved: BTreeSet<String> = files.iter().cloned().collect();
            let mut current = Vec::new();
            collect_files(root, root, &mut current)?;
            for rel in current {
                if !saved.contains(&rel) {
                    let full = root.join(&rel);
                    let _ = fs::remove_file(&full);
                    prune_empty_parents(root, full.parent());
                }
            }
            for rel in &files {
                let src = files_dir.join(rel);
                let dst = root.join(rel);
                if src.is_file() {
                    if let Some(parent) = dst.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    fs::copy(&src, &dst)?;
                }
            }
            Ok(true)
        }
    }
}

pub(super) fn remove_session(store: &Store, session_id: Uuid) {
    let _ = fs::remove_dir_all(session_dir(store, session_id));
}

pub(super) fn remove_turns(store: &Store, session_id: Uuid, turn_ids: &[Uuid]) {
    for turn_id in turn_ids {
        let _ = fs::remove_file(turn_meta_path(store, session_id, *turn_id));
        let _ = fs::remove_dir_all(turn_files_dir(store, session_id, *turn_id));
    }
}

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<String>) -> Result<()> {
    if out.len() >= MAX_FALLBACK_FILES {
        return Ok(());
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if SKIP_DIRS.contains(&name_str.as_ref()) {
                continue;
            }
            collect_files(root, &path, out)?;
        } else if file_type.is_file() {
            if out.len() >= MAX_FALLBACK_FILES {
                return Ok(());
            }
            if entry.metadata()?.len() > MAX_FALLBACK_FILE_BYTES {
                continue;
            }
            if let Ok(rel) = path.strip_prefix(root) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    Ok(())
}

fn prune_empty_parents(root: &Path, mut dir: Option<&Path>) {
    while let Some(current) = dir {
        if current == root || !current.starts_with(root) {
            break;
        }
        if fs::remove_dir(current).is_err() {
            break;
        }
        dir = current.parent();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::tests::TestDirectory;

    fn run_git(root: &Path, args: &[&str]) {
        let mut cmd = process::command("git", root).unwrap();
        cmd.args(args);
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn git_checkpoint_restores_modified_deleted_and_new_files_without_touching_history() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let repo = PathBuf::from(temp.workspace("git-repo"));

        run_git(&repo, &["init"]);
        run_git(&repo, &["config", "user.email", "ela@example.com"]);
        run_git(&repo, &["config", "user.name", "Ela"]);
        run_git(&repo, &["config", "core.autocrlf", "false"]);

        fs::write(repo.join("keep.txt"), "original\n").unwrap();
        fs::write(repo.join("remove-me.txt"), "still here\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "initial"]);

        let session_id = Uuid::new_v4();
        let turn_id = Uuid::new_v4();
        capture(&store, &repo, session_id, turn_id, 0).unwrap();

        // Simulate agent edits during the turn: modify, delete, and create a new file.
        fs::write(repo.join("keep.txt"), "agent modified\n").unwrap();
        fs::remove_file(repo.join("remove-me.txt")).unwrap();
        fs::create_dir_all(repo.join("nested")).unwrap();
        fs::write(repo.join("nested/created.txt"), "brand new\n").unwrap();

        assert!(restore(&store, &repo, session_id, turn_id, 0).unwrap());

        assert_eq!(
            fs::read_to_string(repo.join("keep.txt")).unwrap(),
            "original\n"
        );
        assert_eq!(
            fs::read_to_string(repo.join("remove-me.txt")).unwrap(),
            "still here\n"
        );
        assert!(!repo.join("nested/created.txt").exists());
    }

    #[test]
    fn non_git_snapshot_restores_modified_deleted_and_new_files() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let folder = PathBuf::from(temp.workspace("plain-folder"));

        fs::write(folder.join("a.txt"), "v1").unwrap();
        let session_id = Uuid::new_v4();
        let turn_id = Uuid::new_v4();
        capture(&store, &folder, session_id, turn_id, 0).unwrap();

        fs::write(folder.join("a.txt"), "v2").unwrap();
        fs::write(folder.join("extra.txt"), "temp").unwrap();

        assert!(!restore(&store, &folder, session_id, turn_id, 1).unwrap());
        assert_eq!(fs::read_to_string(folder.join("a.txt")).unwrap(), "v2");
        assert!(restore(&store, &folder, session_id, turn_id, 0).unwrap());

        assert_eq!(fs::read_to_string(folder.join("a.txt")).unwrap(), "v1");
        assert!(!folder.join("extra.txt").exists());
    }
}
