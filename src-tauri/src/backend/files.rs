use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    process,
    store::Store,
    workspaces,
};

const MAX_FILE: usize = 4 * 1024 * 1024;
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
const MAX_RESULTS: usize = 1000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Listing<T> {
    pub items: Vec<T>,
    pub truncated: bool,
    pub next_offset: Option<usize>,
}

#[derive(Debug, Serialize)]
pub(super) struct SearchHit {
    pub path: String,
    pub line: u64,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub(super) struct FileText {
    pub text: String,
    pub revision: String,
}

pub(super) fn list(root: &Path, directory: Option<&str>, offset: usize) -> Result<Listing<String>> {
    if let Some(path) = directory
        && !existing(root, path)?.is_dir()
    {
        return Err(Error::InvalidInput("Select a workspace directory."));
    }
    let out = process::output(
        process::command("rg", root)?.args([
            "--no-config",
            "--no-require-git",
            "--files",
            "--hidden",
            "-g",
            "!.git",
            "-0",
            "--",
            directory.unwrap_or("."),
        ]),
        "ripgrep",
        MAX_OUTPUT,
    )?;
    check_rg(&out)?;
    let mut items: Vec<_> = out
        .bytes
        .split_terminator_null()
        .filter_map(|path| std::str::from_utf8(path).ok())
        .map(portable_path)
        .collect();
    items.sort_unstable();
    let next = offset.saturating_add(MAX_RESULTS);
    let next_offset = (items.len() > next).then_some(next);
    let truncated = out.truncated || next_offset.is_some();
    let items = items.into_iter().skip(offset).take(MAX_RESULTS).collect();
    Ok(Listing {
        items,
        truncated,
        next_offset,
    })
}

pub(super) fn search(root: &Path, query: &str) -> Result<Listing<SearchHit>> {
    if query.trim().is_empty() || query.contains(['\r', '\n', '\0']) {
        return Err(Error::InvalidInput("Enter a single-line search query."));
    }
    let out = process::output(
        process::command("rg", root)?.args([
            "--no-config",
            "--no-require-git",
            "--json",
            "--hidden",
            "-g",
            "!.git",
            "--fixed-strings",
            "--",
            query,
            ".",
        ]),
        "ripgrep",
        MAX_OUTPUT,
    )?;
    check_rg(&out)?;
    let mut items = Vec::new();
    for line in out.bytes.split_inclusive(|byte| *byte == b'\n') {
        if items.len() > MAX_RESULTS || !line.ends_with(b"\n") {
            break;
        }
        let event: Value = serde_json::from_slice(line)
            .map_err(|_| Error::Runtime("ripgrep returned an invalid result.".into()))?;
        if event["type"] != "match" {
            continue;
        }
        let data = &event["data"];
        if let (Some(path), Some(line), Some(text)) = (
            data["path"]["text"].as_str(),
            data["line_number"].as_u64(),
            data["lines"]["text"].as_str(),
        ) {
            items.push(SearchHit {
                path: portable_path(path),
                line,
                text: text.trim_end_matches(['\r', '\n']).to_owned(),
            });
        }
    }
    let truncated = out.truncated || items.len() > MAX_RESULTS;
    items.truncate(MAX_RESULTS);
    Ok(Listing {
        items,
        truncated,
        next_offset: None,
    })
}

pub(super) fn read(root: &Path, path: &str) -> Result<FileText> {
    let path = existing(root, path)?;
    read_text(&path)
}

pub(super) fn write(
    store: &Store,
    workspace: Uuid,
    path: &str,
    text: String,
    expected: Option<&str>,
) -> Result<FileText> {
    if text.len() > MAX_FILE || text.contains('\0') {
        return Err(Error::InvalidInput(
            "Only text files up to 4 MiB are editable.",
        ));
    }
    workspaces::with_root(store, workspace, |root| {
        let relative = relative(path)?;
        let parent = within(root, &root.join(relative.parent().unwrap_or(Path::new(""))))?;
        let target = parent.join(relative.file_name().unwrap());
        let target = match fs::symlink_metadata(&target) {
            Ok(_) => {
                let target = within(root, &target)?;
                let current = read_text(&target)?;
                if Some(current.revision.as_str()) != expected {
                    return Err(Error::Conflict("The file changed since it was opened."));
                }
                target
            }
            Err(error) if error.kind() == ErrorKind::NotFound && expected.is_none() => target,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Err(Error::Conflict("The file was removed after it was opened."));
            }
            Err(error) => return Err(error.into()),
        };
        replace(&target, text.as_bytes(), expected.is_some())?;
        Ok(FileText {
            revision: revision(text.as_bytes()),
            text,
        })
    })
}

pub(super) fn existing(root: &Path, path: &str) -> Result<PathBuf> {
    within(root, &root.join(relative(path)?))
}

pub(super) fn relative(path: &str) -> Result<&Path> {
    let relative = Path::new(path);
    if path.is_empty()
        || path.contains([':', '\0'])
        || relative.components().any(|part| match part {
            Component::Normal(name) => name.eq_ignore_ascii_case(".git"),
            _ => true,
        })
    {
        return Err(Error::InvalidInput("Use a path relative to the workspace."));
    }
    Ok(relative)
}

fn within(root: &Path, path: &Path) -> Result<PathBuf> {
    let canonical = dunce::canonicalize(path)?;
    let inner = canonical
        .strip_prefix(root)
        .map_err(|_| Error::InvalidInput("The path resolves outside the workspace."))?;
    if !inner.as_os_str().is_empty()
        && inner
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(Error::InvalidInput("Use a path outside Git metadata."));
    }
    Ok(canonical)
}

fn read_text(path: &Path) -> Result<FileText> {
    if !path.is_file() {
        return Err(Error::InvalidInput("Select a regular file."));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE || bytes.contains(&0) {
        return Err(Error::InvalidInput(
            "Only text files up to 4 MiB are editable.",
        ));
    }
    let revision = revision(&bytes);
    let text =
        String::from_utf8(bytes).map_err(|_| Error::InvalidInput("The file is not UTF-8."))?;
    Ok(FileText { text, revision })
}

fn replace(target: &Path, bytes: &[u8], overwrite: bool) -> Result<()> {
    let temp = target.with_file_name(format!(".ela-write-{}.tmp", Uuid::new_v4()));
    let mut file = File::create_new(&temp)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        if overwrite {
            fs::set_permissions(&temp, target.metadata()?.permissions())?;
            fs::rename(&temp, target)?;
        } else {
            fs::hard_link(&temp, target)?;
        }
        Ok(())
    })();
    let _ = fs::remove_file(&temp);
    result
}

fn check_rg(out: &process::Output) -> Result<()> {
    if out.truncated || matches!(out.code, Some(0 | 1)) {
        return Ok(());
    }
    Err(Error::Runtime(
        "ripgrep could not read the workspace.".into(),
    ))
}

fn revision(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(super) fn portable_path(path: &str) -> String {
    #[cfg(windows)]
    let path = path.replace('\\', "/");
    path.trim_start_matches("./").to_owned()
}

trait NullSeparated {
    fn split_terminator_null(&self) -> impl Iterator<Item = &[u8]>;
}

impl NullSeparated for [u8] {
    fn split_terminator_null(&self) -> impl Iterator<Item = &[u8]> {
        self.split_inclusive(|byte| *byte == 0)
            .filter_map(|part| part.strip_suffix(&[0]))
    }
}
