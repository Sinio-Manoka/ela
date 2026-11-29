mod local;

use std::{path::Path, process::Command};

pub(super) use local::*;

use serde::{Deserialize, Serialize};

use super::{
    error::{Error, Result},
    files, process,
};

const MAX_OUTPUT: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Change {
    pub path: String,
    pub original_path: Option<String>,
    pub index: char,
    pub worktree: char,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum DiffKind {
    Worktree,
    Staged,
    Untracked,
}

#[derive(Debug, Serialize)]
pub(super) struct Diff {
    pub text: String,
    pub truncated: bool,
}

pub(super) fn status(root: &Path) -> Result<Vec<Change>> {
    let prefix = process::output(
        git(root)?.args(["rev-parse", "--show-prefix"]),
        "Git",
        MAX_OUTPUT,
    )?;
    if prefix.code != Some(0) || prefix.truncated {
        return Err(Error::InvalidInput(
            "This workspace is not in a Git repository.",
        ));
    }
    let prefix = String::from_utf8_lossy(&prefix.bytes);
    let out = process::output(
        git(root)?.args([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
        ]),
        "Git",
        MAX_OUTPUT,
    )?;
    if out.code != Some(0) || out.truncated {
        return Err(Error::Runtime(
            "Git status failed or exceeded the output limit.".into(),
        ));
    }
    parse_status(&out.bytes, prefix.trim_end_matches(['\r', '\n']))
}

pub(super) fn diff(root: &Path, kind: DiffKind, path: Option<&str>) -> Result<Diff> {
    let mut command = git(root)?;
    if let Some(path) = path {
        files::relative(path)?;
    }
    command.args(["diff", "--no-ext-diff", "--no-textconv"]);
    match kind {
        DiffKind::Worktree => {
            command.arg("--relative");
        }
        DiffKind::Staged => {
            command.args(["--relative", "--cached"]);
        }
        DiffKind::Untracked => {
            let path = path.ok_or(Error::InvalidInput("Select an untracked file."))?;
            let file = files::existing(root, path)?;
            if !file.is_file() {
                return Err(Error::InvalidInput("Select a regular file."));
            }
            command.args(["--no-index", "--", "/dev/null", path]);
        }
    }
    if !matches!(kind, DiffKind::Untracked) {
        command.args(["--", path.unwrap_or(".")]);
    }
    let out = process::output(&mut command, "Git", MAX_OUTPUT)?;
    if !out.truncated
        && out.code != Some(0)
        && !(matches!(kind, DiffKind::Untracked) && out.code == Some(1))
    {
        return Err(Error::Runtime("Git diff failed.".into()));
    }
    Ok(Diff {
        text: String::from_utf8_lossy(&out.bytes).into_owned(),
        truncated: out.truncated,
    })
}

fn git(root: &Path) -> Result<Command> {
    let mut command = process::command("git", root)?;
    command.args([
        "--no-optional-locks",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
    ]);
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_EXTERNAL_DIFF",
        "GIT_NAMESPACE",
        "GIT_PREFIX",
    ] {
        command.env_remove(name);
    }
    Ok(command)
}

fn parse_status(bytes: &[u8], prefix: &str) -> Result<Vec<Change>> {
    let mut records = bytes.split_terminator_value(0);
    let mut changes = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            return Err(Error::Runtime(
                "Git returned malformed status output.".into(),
            ));
        }
        let index = char::from(record[0]);
        let worktree = char::from(record[1]);
        let path = String::from_utf8_lossy(&record[3..]);
        let original_path = if matches!(index, 'R' | 'C') || matches!(worktree, 'R' | 'C') {
            let path = records
                .next()
                .ok_or_else(|| Error::Runtime("Git omitted the rename source.".into()))?;
            let path = String::from_utf8_lossy(path);
            path.strip_prefix(prefix).map(files::portable_path)
        } else {
            None
        };
        if let Some(path) = path.strip_prefix(prefix) {
            changes.push(Change {
                path: files::portable_path(path),
                original_path,
                index,
                worktree,
            });
        }
    }
    Ok(changes)
}

trait SplitRecord {
    fn split_terminator_value(&self, delimiter: u8) -> impl Iterator<Item = &[u8]>;
}

impl SplitRecord for [u8] {
    fn split_terminator_value(&self, delimiter: u8) -> impl Iterator<Item = &[u8]> {
        self.split_inclusive(move |b| *b == delimiter)
            .filter_map(move |part| part.strip_suffix(&[delimiter]))
    }
}
