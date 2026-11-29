use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use serde::{Deserialize, Serialize};

use super::{Change, MAX_OUTPUT, git, status};
use crate::backend::{
    error::{Error, Result},
    files, process,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Commit {
    pub id: String,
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
