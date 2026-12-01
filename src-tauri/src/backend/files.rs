use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::{self, File},
    io::{BufRead, BufReader, ErrorKind, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, RwLock, mpsc, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};

use serde::Serialize;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use notify::{Event, EventKind, RecursiveMode, Watcher, event::ModifyKind};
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
    let (items, partial) = workspace_paths(root, directory)?;
    let next = offset.saturating_add(MAX_RESULTS);
    let next_offset = (items.len() > next).then_some(next);
    Ok(Listing {
        items: items.into_iter().skip(offset).take(MAX_RESULTS).collect(),
        truncated: partial || next_offset.is_some(),
        next_offset,
    })
}

fn workspace_paths(root: &Path, directory: Option<&str>) -> Result<(Vec<String>, bool)> {
    let (entries, partial) = workspace_entries(root, directory, false, false)?;
    Ok((entries.into_iter().map(|entry| entry.path).collect(), partial))
}

fn workspace_entries(root: &Path, directory: Option<&str>, include_directories: bool, reference_scan: bool) -> Result<(Vec<ReferencePath>, bool)> {
    let start = directory.map_or_else(|| Ok(root.to_path_buf()), |path| existing(root, path))?;
    let mut walk = ignore::WalkBuilder::new(start);
    walk.standard_filters(!reference_scan).hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            entry.depth() == 0
                || (!entry.file_name().eq_ignore_ascii_case(".git") && !entry.path_is_symlink()
                    && (!reference_scan || safe_reference(Path::new(entry.file_name()))))
        });
    if !reference_scan {
        walk.add_custom_ignore_filename(".rgignore");
    }
    let mut items = Vec::new();
    let mut bytes = 0;
    let mut partial = false;
    for entry in walk.build() {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) if error.depth() == Some(0) => {
                return Err(Error::Runtime(format!("Could not read the workspace: {error}")));
            }
            Err(_) => {
                partial = true;
                continue;
            }
        };
        let Some(kind) = entry.file_type() else { continue };
        if entry.depth() == 0 || !(kind.is_file() || include_directories && kind.is_dir()) {
            continue;
        }
        let Some(path) = entry.path().strip_prefix(root).ok().and_then(Path::to_str) else {
            continue;
        };
        bytes += path.len() + 1;
        if !include_directories && bytes > MAX_OUTPUT {
            partial = true;
            break;
        }
        items.push(ReferencePath { path: portable_path(path), directory: kind.is_dir() });
    }
    if !include_directories {
        items.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    }
    Ok((items, partial))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReferencePath {
    path: String,
    directory: bool,
}

pub(super) fn safe_reference(path: &Path) -> bool {
    path.components().all(|part| {
        part.as_os_str()
            .to_str()
            .is_some_and(|name| !super::agents::is_sensitive_attachment_name(name))
    })
}

#[derive(Clone, Default)]
pub(super) struct ReferenceIndex(Arc<Mutex<HashMap<PathBuf, ReferenceSlot>>>);

struct ReferenceSlot {
    index: Arc<RwLock<IndexedReferences>>,
    touched: Instant,
    stop: Arc<AtomicBool>,
}

impl Drop for ReferenceSlot {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReferenceResults {
    pub items: Vec<ReferencePath>,
    pub has_more: bool,
    pub indexing: bool,
    pub partial: bool,
    pub progress: Option<u8>,
    pub watching: bool,
    pub indexed_count: usize,
}

struct IndexedReferences {
    partial: bool,
    indexing: bool,
    progress: Option<u8>,
    watching: bool,
    paths: BTreeMap<String, IndexedReference>,
}

struct IndexedReference {
    item: ReferencePath,
    lower: String,
    folded_name: String,
}

impl ReferenceIndex {
    pub fn find(&self, root: &Path, query: &str, limit: usize) -> ReferenceResults {
        let index = {
            let mut slots = self.0.lock().unwrap();
            if !slots.contains_key(root) && slots.len() >= 4
                && let Some(oldest) = slots.iter()
                    .min_by_key(|(_, slot)| slot.touched).map(|(path, _)| path.clone())
            {
                slots.remove(&oldest);
            }
            let slot = slots.entry(root.to_owned()).or_insert_with(|| {
                let index = Arc::new(RwLock::new(IndexedReferences {
                    partial: false, indexing: true, progress: None, watching: false, paths: BTreeMap::new(),
                }));
                let stop = Arc::new(AtomicBool::new(false));
                let (worker_index, worker_stop, path) = (index.clone(), stop.clone(), root.to_owned());
                std::thread::spawn(move || watch_reference_index(&path, &worker_index, &worker_stop));
                ReferenceSlot { index, touched: Instant::now(), stop }
            });
            slot.touched = Instant::now();
            slot.index.clone()
        };
        let exact = (limit > 0).then(|| exact_reference(root, query)).flatten();
        let snapshot = index.read().unwrap();
        let (mut items, mut has_more) = if limit == 0 {
            (Vec::new(), false)
        } else {
            snapshot.search(query, limit.saturating_add(1))
        };
        if let Some(exact) = exact {
            items.retain(|item| item.path != exact.path);
            items.insert(0, exact);
        }
        has_more |= items.len() > limit;
        items.truncate(limit);
        ReferenceResults {
            items, has_more, indexing: snapshot.indexing, partial: snapshot.partial,
            progress: snapshot.progress, watching: snapshot.watching, indexed_count: snapshot.paths.len(),
        }
    }
}

fn exact_reference(root: &Path, query: &str) -> Option<ReferencePath> {
    let query = query.trim().replace('\\', "/");
    let relative_path = relative(&query).ok()?;
    if !safe_reference(relative_path) || root.join(relative_path).symlink_metadata().ok()?.is_symlink() {
        return None;
    }
    let path = existing(root, &query).ok()?;
    let relative_path = path.strip_prefix(root).ok()?;
    if !safe_reference(relative_path) {
        return None;
    }
    let metadata = path.metadata().ok()?;
    (metadata.is_file() || metadata.is_dir()).then_some(ReferencePath {
        path: portable_path(relative_path.to_str()?),
        directory: metadata.is_dir(),
    })
}

fn index_entry(item: ReferencePath) -> (String, IndexedReference) {
    let lower = item.path.to_lowercase();
    let folded_name = fold_reference_name(lower.rsplit('/').next().unwrap_or(&lower));
    (item.path.clone(), IndexedReference { item, lower, folded_name })
}

fn rebuild_reference_index(root: &Path, index: &RwLock<IndexedReferences>) {
    {
        let mut state = index.write().unwrap();
        state.indexing = true;
        state.progress = None;
    }
    let result = workspace_entries(root, None, true, true);
    if let Ok((entries, partial)) = result {
        let count = entries.len().max(1);
        let mut paths = BTreeMap::new();
        for (i, entry) in entries.into_iter().enumerate() {
            if i % 256 == 0 {
                index.write().unwrap().progress = Some((i * 100 / count) as u8);
            }
            let (path, entry) = index_entry(entry);
            paths.insert(path, entry);
        }
        let mut state = index.write().unwrap();
        state.paths = paths;
        state.partial = partial;
        state.indexing = false;
        state.progress = Some(100);
    } else {
        let mut state = index.write().unwrap();
        state.partial = true;
        state.indexing = false;
        state.progress = None;
    }
}

fn watch_reference_index(root: &Path, index: &RwLock<IndexedReferences>, stop: &AtomicBool) {
    let (send, receive) = mpsc::sync_channel(1024);
    let overflow = Arc::new(AtomicBool::new(false));
    let event_overflow = overflow.clone();
    let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.as_ref().is_ok_and(|event| !event.need_rescan() && !affects_reference_paths(event.kind)) {
            return;
        }
        if let Err(mpsc::TrySendError::Full(_)) = send.try_send(event) {
            event_overflow.store(true, Ordering::Release);
        }
    }).and_then(|mut watcher| {
        watcher.watch(root, RecursiveMode::Recursive)?;
        Ok(watcher)
    });
    index.write().unwrap().watching = watcher.is_ok();
    rebuild_reference_index(root, index);
    let Ok(_watcher) = watcher else { return };
    while !stop.load(Ordering::Relaxed) {
        let first = match receive.recv_timeout(Duration::from_millis(200)) {
            Ok(event) => event,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        let mut rescan = overflow.swap(false, Ordering::AcqRel);
        let mut paths = BTreeSet::new();
        for event in std::iter::once(first).chain(receive.try_iter().take(1023)) {
            match event {
                Ok(event) if !event.need_rescan() && !event.paths.is_empty() => {
                    for path in event.paths {
                        if path == root {
                            rescan = true;
                            continue;
                        }
                        if let Some(path) = path.strip_prefix(root).ok().and_then(Path::to_str) {
                            let path = portable_path(path);
                            if relative(&path).is_ok_and(safe_reference) {
                                paths.insert(path);
                            }
                        }
                    }
                }
                _ => rescan = true,
            }
        }
        if rescan {
            rebuild_reference_index(root, index);
        } else if !paths.is_empty() {
            refresh_reference_paths(root, index, paths);
        }
    }
}

fn affects_reference_paths(kind: EventKind) -> bool {
    matches!(kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any | EventKind::Other
        | EventKind::Modify(ModifyKind::Name(_) | ModifyKind::Any | ModifyKind::Other))
}

fn refresh_reference_paths(root: &Path, index: &RwLock<IndexedReferences>, paths: BTreeSet<String>) {
    {
        let mut state = index.write().unwrap();
        state.indexing = true;
        state.progress = Some(0);
    }
    let count = paths.len();
    for (i, path) in paths.into_iter().enumerate() {
        let entry = exact_reference(root, &path);
        let subtree = entry.as_ref().filter(|item| item.directory)
            .map(|item| workspace_entries(root, Some(&item.path), true, true)
                .map(|(entries, partial)| (entries.into_iter().map(index_entry).collect::<Vec<_>>(), partial)));
        let mut state = index.write().unwrap();
        if let Some(Err(_)) = subtree {
            state.partial = true;
        } else {
            let prefix = format!("{path}/");
            let children: Vec<_> = state.paths.range(prefix.clone()..)
                .take_while(|(path, _)| path.starts_with(&prefix))
                .map(|(path, _)| path.clone()).collect();
            state.paths.remove(&path);
            for path in children {
                state.paths.remove(&path);
            }
            if let Some(entry) = entry {
                let (path, entry) = index_entry(entry);
                state.paths.insert(path, entry);
            }
            if let Some(Ok((entries, partial))) = subtree {
                state.partial |= partial;
                state.paths.extend(entries);
            }
        }
        state.progress = Some(((i + 1) * 100 / count) as u8);
    }
    index.write().unwrap().indexing = false;
}

impl IndexedReferences {
    fn search(&self, query: &str, limit: usize) -> (Vec<ReferencePath>, bool) {
        let query = query.trim().replace('\\', "/").to_lowercase();
        let terms: Vec<_> = query.split_whitespace().collect();
        let folded_query = fold_reference_name(&query);
        let mut matches: Vec<_> = self.paths.values().filter_map(|IndexedReference { item, lower, folded_name }| {
            let name = lower.rsplit('/').next().unwrap_or(lower);
            let score = if query.is_empty() || lower == &query || name == query {
                0
            } else if name.starts_with(&query) {
                1
            } else if name.contains(&query) {
                2
            } else if lower.contains(&query) {
                3
            } else if terms.len() > 1 && terms.iter().all(|term| lower.contains(term)) {
                4
            } else if !folded_query.is_empty() && folded_name.contains(&folded_query) {
                5
            } else if terms.len() == 1 && query.len() >= 3 && ordered_subsequence(name, &query) {
                6
            } else if terms.len() == 1 && nearby_reference_name(name, &folded_query) {
                7
            } else {
                return None;
            };
            Some((score, item.path.matches('/').count(), !item.directory, item))
        }).collect();
        let compare = |(a, da, fa, left): &(u8, usize, bool, &ReferencePath), (b, db, fb, right): &(u8, usize, bool, &ReferencePath)| {
            (a, da, fa, &left.path).cmp(&(b, db, fb, &right.path))
        };
        let has_more = matches.len() > limit;
        if has_more {
            matches.select_nth_unstable_by(limit, compare);
            matches.truncate(limit);
        }
        matches.sort_unstable_by(compare);
        (matches.into_iter().map(|(_, _, _, item)| item.clone()).collect(), has_more)
    }
}

fn ordered_subsequence(name: &str, query: &str) -> bool {
    let mut name_chars = name.chars();
    query.chars().all(|letter| name_chars.any(|candidate| candidate == letter))
}

fn fold_reference_name(name: &str) -> String {
    name.chars().filter(|letter| letter.is_alphanumeric()).collect()
}

fn nearby_reference_name(name: &str, query: &str) -> bool {
    if query.len() < 7 || !query.is_ascii() {
        return false;
    }
    let stem = fold_reference_name(name.rsplit_once('.').map_or(name, |(stem, _)| stem));
    if !stem.is_ascii() || stem.len().abs_diff(query.len()) > 2 || !stem.starts_with(&query[..3]) {
        return false;
    }
    let mut previous: Vec<_> = (0..=query.len()).collect();
    let mut current = previous.clone();
    for (row, left) in stem.bytes().enumerate() {
        current[0] = row + 1;
        for (column, right) in query.bytes().enumerate() {
            current[column + 1] = (previous[column] + usize::from(left != right))
                .min(previous[column + 1] + 1)
                .min(current[column] + 1);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[query.len()] <= 2
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(super) enum ReferencePayload {
    Text(String),
    Media { #[serde(rename = "mimeType")] mime_type: String, data: String },
}

fn resolve_reference_path(root: &Path, path: &str) -> Result<Option<PathBuf>> {
    let relative_path = relative(path)?;
    if !safe_reference(relative_path) {
        return Err(Error::InvalidInput(
            "Files that may contain credentials cannot be referenced.",
        ));
    }
    let requested = root.join(relative_path);
    match fs::symlink_metadata(&requested) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    }
    let canonical = within(root, &requested)?;
    if !safe_reference(canonical.strip_prefix(root).unwrap_or(&canonical)) {
        return Err(Error::InvalidInput(
            "Files that may contain credentials cannot be referenced.",
        ));
    }
    Ok(Some(canonical))
}

pub(super) fn reference_text_file(root: &Path, path: &str) -> Result<Option<String>> {
    let Some(canonical) = resolve_reference_path(root, path)? else { return Ok(None) };
    let content = format!("Project file: {path}\n\n{}", read_text(&canonical)?.text);
    if content.len() > 512 * 1024 {
        return Err(Error::InvalidInput("This reference is too large. Select a smaller line range."));
    }
    Ok(Some(content))
}

pub(super) fn reference_context(
    root: &Path,
    path: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Result<Option<ReferencePayload>> {
    let Some(canonical) = resolve_reference_path(root, path)? else { return Ok(None) };
    if canonical.is_dir() {
        if start_line.is_some() || end_line.is_some() {
            return Err(Error::InvalidInput("Line references require a file."));
        }
        let (paths, partial) = workspace_entries(root, Some(path), false, true)?;
        let mut files = paths
            .into_iter()
            .map(|file| file.path);
        let listing = files.by_ref().take(150).collect::<Vec<_>>().join("\n");
        let more = if partial || files.next().is_some() {
            "\n[More files in this folder]"
        } else {
            ""
        };
        return Ok(Some(ReferencePayload::Text(format!(
            "Project folder: {path}\nWorkspace-relative file listing:\n{listing}{more}"
        ))));
    }
    let metadata = canonical.metadata()?;
    let bytes = metadata.len();
    let fallback = |reason: &str| ReferencePayload::Text(format!(
        "Project file: {path}\nSize: {bytes} bytes\n{reason} File contents were not included."
    ));
    if !metadata.is_file() {
        return Ok(Some(fallback("This is not a regular file.")));
    }
    let mut file = File::open(&canonical)?;
    let mut header = Vec::new();
    (&mut file).take(16).read_to_end(&mut header)?;
    file.rewind()?;
    if let Some((mime, limit)) = reference_media_type(&header) {
        if start_line.is_some() || end_line.is_some() {
            return Err(Error::InvalidInput("Line ranges require a text file."));
        }
        let mut data = Vec::new();
        if bytes <= limit {
            file.take(limit + 1).read_to_end(&mut data)?;
            if data.len() as u64 <= limit {
                return Ok(Some(ReferencePayload::Media { mime_type: mime.into(), data: STANDARD.encode(data) }));
            }
        }
        return Ok(Some(fallback("This media file exceeds the inline attachment limit.")));
    }

    let mut reader = BufReader::new(file);
    let range = match (start_line, end_line) {
        (None, None) => None,
        (Some(start), end) if start > 0 && end.unwrap_or(start) >= start => {
            for _ in 1..start {
                if reader.skip_until(b'\n')? == 0 {
                    return Err(Error::InvalidInput("The selected line range is outside the file."));
                }
            }
            Some((start, end.unwrap_or(start)))
        }
        _ => return Err(Error::InvalidInput("Enter a valid file line range.")),
    };
    const PREVIEW_BYTES: usize = 32 * 1024;
    let mut buffer = Vec::new();
    reader.take(PREVIEW_BYTES as u64 + 1).read_to_end(&mut buffer)?;
    let truncated = buffer.len() > PREVIEW_BYTES;
    buffer.truncate(PREVIEW_BYTES);
    let text = match std::str::from_utf8(&buffer) {
        Ok(text) if !text.contains('\0') => Some(text),
        Err(error) if truncated && error.error_len().is_none() && !buffer.contains(&0) =>
            std::str::from_utf8(&buffer[..error.valid_up_to()]).ok(),
        _ => None,
    };
    let Some(text) = text else {
        if range.is_some() {
            return Err(Error::InvalidInput("Line ranges require a UTF-8 text file."));
        }
        return Ok(Some(fallback("This format has no inline preview.")));
    };
    let (heading, text, limited) = if let Some((start, end)) = range {
        let mut lines = text.split('\n');
        let requested = end - start + 1;
        let lines: Vec<_> = lines.by_ref().take(requested).collect();
        if lines.len() < requested && !truncated {
            return Err(Error::InvalidInput("The selected line range is outside the file."));
        }
        let limited = truncated && lines.len() <= requested && text.matches('\n').count() < requested;
        (format!("Project file: {path}, lines {start}–{end}"), lines.join("\n"), limited)
    } else {
        (format!("Project file: {path}"), text.to_owned(), truncated)
    };
    let note = if limited { "\n[Preview truncated. Request a smaller line range for more detail.]" } else { "" };
    Ok(Some(ReferencePayload::Text(format!("{heading}\n\n{text}{note}"))))
}

fn reference_media_type(header: &[u8]) -> Option<(&'static str, u64)> {
    let mime = if header.starts_with(b"\x89PNG\r\n\x1a\n") { "image/png" }
        else if header.starts_with(b"\xff\xd8\xff") { "image/jpeg" }
        else if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") { "image/gif" }
        else if header.starts_with(b"RIFF") && header.get(8..12) == Some(b"WEBP") { "image/webp" }
        else if header.starts_with(b"%PDF-") { return Some(("application/pdf", 10 * 1024 * 1024)); }
        else { return None };
    Some((mime, 2 * 1024 * 1024))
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
