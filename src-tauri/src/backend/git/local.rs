use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use super::{Change, DiffKind, MAX_OUTPUT, diff, git, status};
use crate::backend::{
    error::{Error, Result},
    files, process,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Commit {
    pub id: String,
}

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct CommitContext {
    scope: &'static str,
    files: Vec<(String, char)>,
    diff: String,
    truncated: bool,
}

pub(in crate::backend) fn commit_context(root: &Path) -> Result<CommitContext> {
    const FILE_LIMIT: usize = 200;
    const PATCH_LIMIT: usize = 24_000;
    let changes = status(root)?;
    let staged = changes.iter().any(|change| !matches!(change.index, ' ' | '?'));
    let mut context = CommitContext {
        scope: if staged { "staged" } else { "working tree" },
        files: Vec::new(),
        diff: String::new(),
        truncated: false,
    };
    for change in changes {
        let code = if staged { change.index } else { change.worktree };
        if code == ' ' || (staged && code == '?') {
            continue;
        }
        let relative = files::relative(&change.path)?;
        let original_safe = change.original_path.as_deref()
            .map(files::relative).transpose()?.is_none_or(files::safe_reference);
        if !files::safe_reference(relative) || !original_safe {
            context.truncated = true;
            continue;
        }
        if context.files.len() >= FILE_LIMIT {
            context.truncated = true;
            break;
        }
        let kind = if staged { DiffKind::Staged } else if code == '?' { DiffKind::Untracked } else { DiffKind::Worktree };
        if context.diff.len() < PATCH_LIMIT {
            match diff(root, kind, Some(&change.path), change.original_path.as_deref()) {
                Ok(patch) => {
                    let remaining = PATCH_LIMIT - context.diff.len();
                    let end = patch.text.floor_char_boundary(remaining.min(patch.text.len()));
                    context.diff.push_str(&patch.text[..end]);
                    context.truncated |= patch.truncated || end < patch.text.len();
                }
                Err(_) => context.truncated = true,
            }
        } else {
            context.truncated = true;
        }
        context.files.push((change.path, code));
    }
    if context.files.is_empty() {
        return Err(Error::Conflict("No changes are available to generate a commit message."));
    }
    Ok(context)
}

pub(in crate::backend) fn file_context(
    root: &Path,
    kind: DiffKind,
    path: &str,
) -> Result<Option<String>> {
    let relative = files::relative(path)?;
    if !files::safe_reference(relative) {
        return Err(Error::InvalidInput(
            "Files that may contain credentials cannot be referenced.",
        ));
    }
    if !matches!(kind, DiffKind::Staged) {
        let current = files::reference_text_file(root, path)?;
        if current.is_some() || matches!(kind, DiffKind::Untracked) {
            return Ok(current);
        }
    }
    let prefix = run(
        git(root)?.args(["rev-parse", "--show-prefix"]),
        "locate the file in Git",
    )?;
    let full_path = format!("{}{path}", prefix.trim_end_matches(['\r', '\n']));
    let versions: &[(&str, &str)] = if matches!(kind, DiffKind::Staged) {
        &[
            ("", "staged index"),
            ("HEAD", "last committed version of deleted file"),
        ]
    } else {
        &[("", "index version of deleted file")]
    };
    for (revision, label) in versions {
        let spec = format!("{revision}:{full_path}");
        let blob = process::output(
            git(root)?.args(["cat-file", "blob", &spec]),
            "Git",
            500 * 1024,
        )?;
        if blob.truncated {
            return Err(Error::InvalidInput(
                "This file is too large. Select lines in the diff instead.",
            ));
        }
        if blob.code != Some(0) {
            continue;
        }
        if blob.bytes.contains(&0) {
            return Err(Error::InvalidInput("Only text files can be referenced."));
        }
        let content = String::from_utf8(blob.bytes)
            .map_err(|_| Error::InvalidInput("Only UTF-8 text files can be referenced."))?;
        return Ok(Some(format!("Project file: {path} ({label})\n\n{content}")));
    }
    Ok(None)
}

#[derive(Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct PushTarget {
    branch: String,
    remote: String,
    remote_branch: String,
    has_upstream: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ahead: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    behind: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    has_commits: Option<bool>,
}

pub(in crate::backend) fn push_target(root: &Path) -> Result<Option<PushTarget>> {
    require_root(root)?;
    let branch = run(
        git(root)?.args(["branch", "--show-current"]),
        "read the current branch",
    )?;
    let branch = branch.trim();
    if branch.is_empty() {
        return Ok(None);
    }
    let remotes = run(git(root)?.arg("remote"), "list configured remotes")?;
    let configured_remote = push_config(root, &format!("branch.{branch}.remote"))?;
    let configured_ref = push_config(root, &format!("branch.{branch}.merge"))?;
    let (remote, remote_branch, has_upstream) = match (configured_remote, configured_ref) {
        (Some(remote), Some(reference)) => {
            let Some(name) = reference.strip_prefix("refs/heads/") else {
                return Ok(None);
            };
            (remote, name.to_owned(), true)
        }
        (None, None) => {
            let targets: Vec<_> = remotes.lines().collect();
            let remote = if targets.contains(&"origin") {
                "origin"
            } else if let [only] = targets.as_slice() {
                only
            } else {
                return Ok(None);
            };
            (remote.to_owned(), branch.to_owned(), false)
        }
        _ => return Ok(None),
    };
    if !remotes.lines().any(|name| name == remote) {
        return Ok(None);
    }
    validate_branch(root, &remote_branch)?;
    let has_commits = process::output(
        git(root)?.args(["rev-parse", "--verify", "HEAD"]), "Git", 4096,
    )?.code == Some(0);
    let (ahead, behind) = if has_upstream && has_commits {
        let output = process::output(
            git(root)?.args(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
            "Git", 4096,
        )?;
        if output.code == Some(0) && !output.truncated {
            let counts = String::from_utf8_lossy(&output.bytes);
            let mut fields = counts.split_whitespace();
            (fields.next().and_then(|count| count.parse().ok()), fields.next().and_then(|count| count.parse().ok()))
        } else {
            (None, None)
        }
    } else {
        (None, None)
    };
    Ok(Some(PushTarget {
        branch: branch.into(),
        remote,
        remote_branch,
        has_upstream,
        ahead,
        behind,
        has_commits: (!has_commits).then_some(false),
    }))
}

fn push_config(root: &Path, key: &str) -> Result<Option<String>> {
    let result = process::output(git(root)?.args(["config", "--get", key]), "Git", 4096)?;
    match (result.code, result.truncated) {
        (Some(0), false) => Ok(Some(
            String::from_utf8_lossy(&result.bytes).trim().to_owned(),
        )),
        (Some(1), false) => Ok(None),
        _ => Err(Error::Runtime(
            "Git could not read the branch's push configuration.".into(),
        )),
    }
}

pub(in crate::backend) fn push(root: &Path, expected: &PushTarget) -> Result<()> {
    let current = push_target(root)?;
    if !current.as_ref().is_some_and(|target| {
        target.branch == expected.branch && target.remote == expected.remote
            && target.remote_branch == expected.remote_branch && target.has_upstream == expected.has_upstream
    }) {
        return Err(Error::Conflict(
            "The push destination changed. Review it before pushing.",
        ));
    }
    if current.is_some_and(|target| target.has_commits == Some(false)) {
        return Err(Error::Conflict("Create a commit before pushing this branch."));
    }
    let mut command = git(root)?;
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .arg("-c")
        .arg(format!("remote.{}.mirror=false", expected.remote))
        .args(["push", "--no-follow-tags", "--recurse-submodules=no"]);
    if !expected.has_upstream {
        command.arg("--set-upstream");
    }
    command.args([
        "--",
        &expected.remote,
        &format!(
            "refs/heads/{}:refs/heads/{}",
            expected.branch, expected.remote_branch,
        ),
    ]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = process::spawn(&mut command, "Git push")?;
    let mut pipe = child.stderr.take().expect("Git push stderr is piped");
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut tail = Vec::new();
        let mut chunk = [0; 4096];
        while let Ok(count @ 1..) = pipe.read(&mut chunk) {
            tail.extend_from_slice(&chunk[..count]);
            if tail.len() > 8192 {
                tail.drain(..tail.len() - 8192);
            }
        }
        let _ = send.send(tail);
    });
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() {
                return Ok(());
            }
            let details = receive.recv_timeout(Duration::from_secs(1)).unwrap_or_default();
            return Err(Error::Runtime(push_error(&String::from_utf8_lossy(&details)).into()));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::Runtime(
                "Git push timed out. Check the remote branch before retrying.".into(),
            ));
        }
        std::thread::sleep(Duration::from_millis(80));
    }
}

fn push_error(details: &str) -> &'static str {
    let details = details.to_ascii_lowercase();
    if ["non-fast-forward", "fetch first", "tip of your current branch is behind", "contains work that you do not have"]
        .iter().any(|message| details.contains(message))
    {
        "The remote branch has commits you need to integrate before pushing."
    } else if ["authentication failed", "terminal prompts disabled", "permission denied", "could not read username"]
        .iter().any(|message| details.contains(message))
    {
        "Git could not authenticate. Sign in with your Git credential helper or check your SSH key."
    } else if details.contains("repository not found") || details.contains("does not appear to be a git repository") {
        "Git could not find the remote repository. Check the remote URL and your access."
    } else if details.contains("could not resolve host") || details.contains("failed to connect") {
        "Git could not reach the remote. Check your network connection."
    } else if ["protected branch", "hook declined", "repository rule violations"].iter().any(|message| details.contains(message)) {
        "A repository rule or Git hook rejected the push. Check the branch rules or run Git push in a terminal for details."
    } else {
        "Git could not push the branch. Run Git push in a terminal for details."
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Branch {
    pub name: String,
    pub commit: String,
    pub current: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(in crate::backend) enum BranchEdit {
    Create { name: String },
    Switch { name: String },
    Rename { old: String, new: String },
    Delete { name: String },
}

#[derive(Debug, Serialize)]
pub(in crate::backend) struct Worktree {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    pub prunable: bool,
}

pub(in crate::backend) fn set_staged(
    root: &Path,
    paths: &[String],
    staged: bool,
) -> Result<Vec<Change>> {
    if paths.is_empty() {
        return Err(Error::InvalidInput("Select at least one path."));
    }
    for path in paths {
        files::relative(path)?;
    }
    let mut command = git(root)?;
    if staged {
        command.args(["add", "--"]);
    } else {
        // With explicit pathspecs, reset updates only the index and also works before the first commit.
        command.args(["reset", "--"]);
    }
    run(
        command.args(paths),
        if staged {
            "stage paths"
        } else {
            "unstage paths"
        },
    )?;
    status(root)
}

pub(in crate::backend) fn stage_all(root: &Path) -> Result<()> {
    run(git(root)?.args(["add", "--all", "--", "."]), "stage all changes")?;
    Ok(())
}

pub(in crate::backend) fn commit(root: &Path, message: &str) -> Result<Commit> {
    require_root(root)?;
    let message = message.trim();
    if message.is_empty() || message.contains('\0') {
        return Err(Error::InvalidInput("Enter a commit message."));
    }
    run(
        git(root)?.args(["commit", "--message", message]),
        "commit staged changes",
    )?;
    let id = run(
        git(root)?.args(["rev-parse", "--verify", "HEAD"]),
        "read the new commit ID",
    )?;
    Ok(Commit {
        id: id.trim().to_owned(),
    })
}

pub(in crate::backend) fn branches(root: &Path) -> Result<Vec<Branch>> {
    let output = run(
        git(root)?.args([
            "for-each-ref",
            "--format=%(refname:short)%00%(objectname)%00%(HEAD)",
            "refs/heads",
        ]),
        "list local branches",
    )?;
    output
        .lines()
        .map(|line| {
            let mut fields = line.split('\0');
            match (fields.next(), fields.next(), fields.next(), fields.next()) {
                (Some(name), Some(commit), Some(current), None) => Ok(Branch {
                    name: name.to_owned(),
                    commit: commit.to_owned(),
                    current: current == "*",
                }),
                _ => Err(Error::Runtime(
                    "Git returned an invalid branch record.".into(),
                )),
            }
        })
        .collect()
}

pub(in crate::backend) fn edit_branch(root: &Path, edit: BranchEdit) -> Result<Vec<Branch>> {
    require_root(root)?;
    let mut command = git(root)?;
    match edit {
        BranchEdit::Create { name } => {
            validate_branch(root, &name)?;
            command.args(["branch", "--", &name]);
        }
        BranchEdit::Switch { name } => {
            validate_branch(root, &name)?;
            command.args(["switch", "--no-guess", "--", &name]);
        }
        BranchEdit::Rename { old, new } => {
            validate_branch(root, &old)?;
            validate_branch(root, &new)?;
            command.args(["branch", "-m", "--", &old, &new]);
        }
        BranchEdit::Delete { name } => {
            validate_branch(root, &name)?;
            command.args(["branch", "-d", "--", &name]);
        }
    }
    run(&mut command, "change the branch")?;
    branches(root)
}

pub(in crate::backend) fn worktrees(root: &Path) -> Result<Vec<Worktree>> {
    let output = run(
        git(root)?.args(["worktree", "list", "--porcelain", "-z"]),
        "list worktrees",
    )?;
    parse_worktrees(&output)
}

pub(in crate::backend) fn create_worktree(
    root: &Path,
    path: &str,
    branch: &str,
    create_branch: bool,
) -> Result<Worktree> {
    require_root(root)?;
    validate_branch(root, branch)?;
    let path = destination(path)?;
    let mut command = git(root)?;
    command.args(["worktree", "add"]);
    if create_branch {
        command.args(["-b", branch, "--"]).arg(&path);
    } else {
        command.arg("--").arg(&path).arg(branch);
    }
    run(&mut command, "create the worktree")?;
    find_worktree(root, &path)
}

pub(in crate::backend) fn remove_worktree(root: &Path, path: &str) -> Result<Vec<Worktree>> {
    require_root(root)?;
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(Error::InvalidInput("Select an absolute worktree path."));
    }
    let worktree = find_worktree(root, &dunce::canonicalize(path)?)?;
    run(
        git(root)?.args(["worktree", "remove", "--", &worktree.path]),
        "remove the worktree",
    )?;
    worktrees(root)
}

fn find_worktree(root: &Path, path: &Path) -> Result<Worktree> {
    worktrees(root)?
        .into_iter()
        .find(|entry| dunce::canonicalize(&entry.path).is_ok_and(|candidate| candidate == path))
        .ok_or(Error::NotFound(
            "This worktree does not belong to the workspace repository.",
        ))
}

fn destination(path: &str) -> Result<PathBuf> {
    let path = Path::new(path);
    let name = path
        .file_name()
        .ok_or(Error::InvalidInput("Select a worktree folder."))?;
    if !path.is_absolute()
        || name.eq_ignore_ascii_case(".git")
        || path
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(Error::InvalidInput(
            "Select an absolute worktree folder outside Git metadata.",
        ));
    }
    let parent = dunce::canonicalize(
        path.parent()
            .ok_or(Error::InvalidInput("Select a parent folder."))?,
    )?;
    if parent
        .components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(Error::InvalidInput(
            "Select a worktree folder outside Git metadata.",
        ));
    }
    let target = parent.join(name);
    match fs::symlink_metadata(&target) {
        Ok(info) if info.file_type().is_dir() && fs::read_dir(&target)?.next().is_none() => {
            Ok(dunce::canonicalize(target)?)
        }
        Ok(_) => Err(Error::InvalidInput(
            "Select a new folder or an empty folder for the worktree.",
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(target),
        Err(error) => Err(error.into()),
    }
}

fn validate_branch(root: &Path, name: &str) -> Result<()> {
    if name.is_empty()
        || name.starts_with('-')
        || name.contains("@{")
        || name.chars().any(char::is_control)
    {
        return Err(Error::InvalidInput("Enter a valid local branch name."));
    }
    let output = process::output(
        git(root)?.args(["check-ref-format", "--branch", name]),
        "Git",
        4096,
    )?;
    if output.code != Some(0) || output.truncated {
        return Err(Error::InvalidInput("Enter a valid local branch name."));
    }
    Ok(())
}

fn require_root(root: &Path) -> Result<()> {
    let prefix = run(
        git(root)?.args(["rev-parse", "--show-prefix"]),
        "locate the repository root",
    )?;
    if !prefix.trim_end_matches(['\r', '\n']).is_empty() {
        return Err(Error::InvalidInput(
            "Open the repository root or worktree root for repository-wide changes.",
        ));
    }
    Ok(())
}

fn run(command: &mut Command, action: &str) -> Result<String> {
    let output = process::output(command, "Git", MAX_OUTPUT)?;
    if output.code != Some(0) || output.truncated {
        return Err(Error::Runtime(format!(
            "Git could not {action}. Check the repository state and Git configuration."
        )));
    }
    String::from_utf8(output.bytes)
        .map_err(|_| Error::Runtime("Git returned invalid UTF-8.".into()))
}

fn parse_worktrees(output: &str) -> Result<Vec<Worktree>> {
    output
        .split("\0\0")
        .filter(|record| !record.is_empty())
        .map(|record| {
            let mut fields = record.split('\0');
            let path = fields
                .next()
                .and_then(|line| line.strip_prefix("worktree "))
                .ok_or_else(|| Error::Runtime("Git omitted the worktree path.".into()))?;
            let mut tree = Worktree {
                path: path.to_owned(),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                prunable: false,
            };
            for field in fields {
                let (key, value) = field.split_once(' ').unwrap_or((field, ""));
                match key {
                    "HEAD" => tree.head = Some(value.to_owned()),
                    "branch" => {
                        tree.branch = Some(
                            value
                                .strip_prefix("refs/heads/")
                                .unwrap_or(value)
                                .to_owned(),
                        )
                    }
                    "detached" => tree.detached = true,
                    "bare" => tree.bare = true,
                    "locked" => tree.locked = true,
                    "prunable" => tree.prunable = true,
                    _ => {}
                }
            }
            Ok(tree)
        })
        .collect()
}
