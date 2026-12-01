mod local;

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::Path,
    process::Command,
};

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

#[derive(Debug, Default, Serialize)]
struct LineCounts {
    added: u64,
    removed: u64,
    binary: bool,
}

#[derive(Debug, Serialize)]
struct SummaryChange {
    #[serde(flatten)]
    change: Change,
    lines: Option<LineCounts>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    branch: String,
    changes: Vec<SummaryChange>,
    added: u64,
    removed: u64,
    partial: bool,
}

pub(super) fn summary(root: &Path) -> Result<Summary> {
    let changes = status(root)?;
    let branch = process::output(
        git(root)?.args(["symbolic-ref", "--quiet", "--short", "HEAD"]),
        "Git",
        MAX_OUTPUT,
    )?;
    let branch = if branch.code == Some(0) {
        String::from_utf8_lossy(&branch.bytes).trim_end().to_owned()
    } else {
        "Detached HEAD".into()
    };
    let has_head = process::output(
        git(root)?.args(["rev-parse", "--verify", "HEAD"]),
        "Git",
        MAX_OUTPUT,
    )?
    .code
        == Some(0);
    let mut tracked = HashMap::<String, LineCounts>::new();
    let mut tracked_partial = false;
    let bases: &[&str] = if has_head {
        &["HEAD"]
    } else {
        &["--cached", ""]
    };
    for base in bases {
        let mut command = git(root)?;
        command.args([
            "diff",
            "--numstat",
            "-z",
            "--relative",
            "--no-ext-diff",
            "--no-textconv",
        ]);
        if !base.is_empty() {
            command.arg(base);
        }
        tracked_partial |= read_numstat(command.args(["--", "."]), &mut tracked)?;
    }

    let mut summary = Summary {
        branch,
        changes: Vec::with_capacity(changes.len()),
        added: 0,
        removed: 0,
        partial: tracked_partial,
    };
    // Bound reads of untracked text while keeping every file in the summary.
    let mut remaining = (32 * 1024 * 1024) as u64;
    for change in changes {
        let lines = if change.index == '?' {
            untracked_lines(root, &change.path, &mut remaining)
        } else {
            tracked
                .remove(&change.path)
                .or_else(|| (!tracked_partial).then(LineCounts::default))
        };
        if let Some(lines) = &lines {
            summary.added += lines.added;
            summary.removed += lines.removed;
        } else {
            summary.partial = true;
        }
        summary.changes.push(SummaryChange { change, lines });
    }
    Ok(summary)
}

fn read_numstat(command: &mut Command, counts: &mut HashMap<String, LineCounts>) -> Result<bool> {
    let out = process::output(command, "Git", MAX_OUTPUT)?;
    if !out.truncated && out.code != Some(0) {
        return Err(Error::Runtime("Git could not count changed lines.".into()));
    }
    let mut records = out.bytes.split_terminator_value(0);
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, |byte| *byte == b'\t');
        let (Some(added), Some(removed), Some(mut path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            return Err(Error::Runtime("Git returned malformed line counts.".into()));
        };
        // With -z, a rename or copy carries its source and destination as separate records.
        if path.is_empty() {
            records.next();
            let Some(destination) = records.next() else {
                if out.truncated {
                    break;
                }
                return Err(Error::Runtime("Git omitted the destination path.".into()));
            };
            path = destination;
        }
        let lines = counts
            .entry(files::portable_path(&String::from_utf8_lossy(path)))
            .or_default();
        let count = |value: &[u8]| std::str::from_utf8(value).ok()?.parse::<u64>().ok();
        match (count(added), count(removed)) {
            (Some(added), Some(removed)) => {
                lines.added += added;
                lines.removed += removed;
            }
            (None, None) if added == b"-" && removed == b"-" => lines.binary = true,
            _ => return Err(Error::Runtime("Git returned invalid line counts.".into())),
        }
    }
    Ok(out.truncated)
}

fn untracked_lines(root: &Path, path: &str, remaining: &mut u64) -> Option<LineCounts> {
    let path_in_workspace = files::existing(root, path).ok()?;
    let metadata = fs::symlink_metadata(root.join(path)).ok()?;
    if metadata.is_symlink() {
        return Some(LineCounts {
            added: 1,
            ..Default::default()
        });
    }
    if !metadata.is_file() || metadata.len() > *remaining {
        return None;
    }
    let file = File::open(path_in_workspace).ok()?;
    let mut input = BufReader::with_capacity(8_000, file);
    if input.fill_buf().ok()?.contains(&0) {
        return Some(LineCounts {
            binary: true,
            ..Default::default()
        });
    }
    let mut text = Vec::new();
    input.take(*remaining + 1).read_to_end(&mut text).ok()?;
    let len = text.len() as u64;
    if len > *remaining {
        return None;
    }
    *remaining -= len;
    let added = text.iter().filter(|byte| **byte == b'\n').count() as u64
        + u64::from(text.last().is_some_and(|byte| *byte != b'\n'));
    Some(LineCounts {
        added,
        ..Default::default()
    })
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

pub(super) fn diff(
    root: &Path,
    kind: DiffKind,
    path: Option<&str>,
    original_path: Option<&str>,
) -> Result<Diff> {
    let mut command = git(root)?;
    if let Some(path) = path {
        files::relative(path)?;
    }
    if let Some(original) = original_path {
        files::relative(original)?;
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
        if original_path.is_some() && path.is_some() {
            command.arg("--find-renames");
        }
        command.args(["--", path.unwrap_or(".")]);
        if let Some(original) =
            original_path.filter(|original| path.is_some_and(|path| path != *original))
        {
            command.arg(original);
        }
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
