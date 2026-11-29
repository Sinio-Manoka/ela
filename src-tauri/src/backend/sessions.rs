use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    store::Store,
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum RuntimeKind {
    Codex,
    Claude,
    OpenCode,
}

impl RuntimeKind {
    pub fn program(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude-agent-acp",
            Self::OpenCode => "opencode",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Session {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub runtime: RuntimeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<Uuid>,
    pub title: String,
    pub created_at: u64,
    pub last_used_at: u64,
    #[serde(default)]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_session_id: Option<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub(super) struct SessionCatalog(Vec<Session>);

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum MessageRole {
    User,
    Assistant,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum TurnStatus {
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Message {
    pub turn_id: Uuid,
    pub role: MessageRole,
    pub text: String,
    pub at: u64,
    pub status: Option<TurnStatus>,
}

pub(super) fn create(
    store: &Store,
    workspace_id: Uuid,
    runtime: RuntimeKind,
    title: String,
    provider_id: Option<Uuid>,
) -> Result<Session> {
    let title = validate_title(&title)?;
    store.update(|data| {
        data.workspaces.get(workspace_id)?;
        if let Some(provider_id) = provider_id {
            data.providers
                .get(provider_id)?
                .settings
                .kind
                .ensure_runtime(runtime)?;
        }
        let timestamp = now();
        let session = Session {
            id: Uuid::new_v4(),
            workspace_id,
            runtime,
            provider_id,
            title: title.to_owned(),
            created_at: timestamp,
            last_used_at: timestamp,
            archived: false,
            deleted: false,
            runtime_session_id: None,
        };
        data.sessions.0.push(session.clone());
        Ok(session)
    })
}

pub(super) fn list(
    store: &Store,
    workspace_id: Uuid,
    include_archived: bool,
) -> Result<Vec<Session>> {
    store.read(|data| {
        data.workspaces.get(workspace_id)?;
        let mut items: Vec<_> = data
            .sessions
            .0
            .iter()
            .filter(|session| {
                session.workspace_id == workspace_id
                    && !session.deleted
                    && (include_archived || !session.archived)
            })
            .cloned()
            .collect();
        items.sort_by_key(|item| std::cmp::Reverse(item.last_used_at));
        Ok(items)
    })
}

pub(super) fn get(store: &Store, id: Uuid) -> Result<Session> {
    store.read(|data| {
        let session = data
            .sessions
            .0
            .iter()
            .find(|session| session.id == id && !session.deleted)
            .ok_or(Error::NotFound("Session not found."))?;
        data.workspaces.get(session.workspace_id)?;
        Ok(session.clone())
    })
}

pub(super) fn mark_used(store: &Store, id: Uuid, remote_id: Option<&str>) -> Result<()> {
    store.update(|data| {
        let session = data
            .sessions
            .0
            .iter_mut()
            .find(|session| session.id == id && !session.deleted)
            .ok_or(Error::NotFound("Session not found."))?;
        if let Some(remote_id) = remote_id {
            session.runtime_session_id = Some(remote_id.to_owned());
        }
        session.last_used_at = now();
        Ok(())
    })
}

fn validate_title(title: &str) -> Result<&str> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 120 || title.chars().any(char::is_control) {
        return Err(Error::InvalidInput(
            "Enter a session title between 1 and 120 characters.",
        ));
    }
    Ok(title)
}

pub(super) fn rename(store: &Store, id: Uuid, title: &str) -> Result<Session> {
    let title = validate_title(title)?;
    edit(store, id, |session| session.title = title.to_owned())
}

pub(super) fn archive(store: &Store, id: Uuid, archived: bool) -> Result<Session> {
    get(store, id)?;
    let _lock = Journal::new(store, id).reserve_turn()?;
    edit(store, id, |session| session.archived = archived)
}

fn edit(store: &Store, id: Uuid, update: impl FnOnce(&mut Session)) -> Result<Session> {
    store.update(|data| {
        let session = data
            .sessions
            .0
            .iter_mut()
            .find(|session| session.id == id && !session.deleted)
            .ok_or(Error::NotFound("Session not found."))?;
        data.workspaces.get(session.workspace_id)?;
        update(session);
        Ok(session.clone())
    })
}

pub(super) fn delete(store: &Store, id: Uuid) -> Result<()> {
    store.read(|data| {
        let session = data
            .sessions
            .0
            .iter()
            .find(|session| session.id == id)
            .ok_or(Error::NotFound("Session not found."))?;
        data.workspaces.get(session.workspace_id)?;
        Ok(())
    })?;
    let journal = Journal::new(store, id);
    let _lock = journal.reserve_turn()?;
    store.update(|data| {
        let session = data
            .sessions
            .0
            .iter_mut()
            .find(|session| session.id == id)
            .ok_or(Error::NotFound("Session not found."))?;
        data.workspaces.get(session.workspace_id)?;
        // Hide the session before removing its transcript so deletion can be retried after interruption.
        session.deleted = true;
        Ok(())
    })?;
    match fs::remove_file(journal.path()) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    store.update(|data| {
        data.sessions.0.retain(|session| session.id != id);
        Ok(())
    })
}

pub(super) struct Journal {
    base: PathBuf,
    id: Uuid,
}

impl Journal {
    pub fn new(store: &Store, id: Uuid) -> Self {
        Self {
            base: store.directory().join("sessions"),
            id,
        }
    }

    pub fn reserve_turn(&self) -> Result<File> {
        fs::create_dir_all(&self.base)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.base.join(format!("{}.lock", self.id)))?;
        match lock.try_lock() {
            Ok(()) => Ok(lock),
            Err(TryLockError::WouldBlock) => Err(Error::Conflict(
                "A turn is already running in this session.",
            )),
            Err(TryLockError::Error(error)) => Err(error.into()),
        }
    }

    pub fn read(&self) -> Result<Vec<Message>> {
        let mut messages = Vec::new();
        self.visit(|message| {
            messages.push(message);
            true
        })?;
        Ok(messages)
    }

    fn visit(&self, mut visit: impl FnMut(Message) -> bool) -> Result<()> {
        let file = match File::open(self.path()) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let mut reader = BufReader::new(file);
        let mut line = Vec::new();
        while reader.read_until(b'\n', &mut line)? != 0 {
            let Some(record) = line.strip_suffix(b"\n") else {
                break;
            };
            if !record.is_empty() && !visit(serde_json::from_slice(record)?) {
                break;
            }
            line.clear();
        }
        Ok(())
    }

    pub fn append(&self, message: Message) -> Result<()> {
        let mut bytes = serde_json::to_vec(&message)?;
        bytes.push(b'\n');
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path())?;
        truncate_partial_record(&mut file)?;
        file.seek(SeekFrom::End(0))?;
        file.write_all(&bytes)?;
        file.sync_data()?;
        Ok(())
    }

    fn path(&self) -> PathBuf {
        self.base.join(format!("{}.jsonl", self.id))
    }
}

fn truncate_partial_record(file: &mut File) -> Result<()> {
    let mut offset = file.metadata()?.len();
    while offset > 0 {
        let mut block = [0; 4096];
        let length = offset.min(block.len() as u64) as usize;
        offset -= length as u64;
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut block[..length])?;
        if let Some(index) = block[..length].iter().rposition(|byte| *byte == b'\n') {
            let last_record = offset + index as u64 + 1;
            if last_record != file.metadata()?.len() {
                file.set_len(last_record)?;
            }
            return Ok(());
        }
    }
    file.set_len(0)?;
    Ok(())
}

pub(super) fn history(store: &Store, id: Uuid) -> Result<Vec<Message>> {
    get(store, id)?;
    Journal::new(store, id).read()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchHit {
    pub session_id: Uuid,
    pub title: String,
    pub turn_id: Option<Uuid>,
    pub role: Option<MessageRole>,
    pub excerpt: String,
}

#[derive(Debug, Serialize)]
pub(super) struct SearchResults {
    pub hits: Vec<SearchHit>,
    pub truncated: bool,
}

pub(super) fn search(
    store: &Store,
    workspace: Uuid,
    query: &str,
    include_archived: bool,
) -> Result<SearchResults> {
    const LIMIT: usize = 100;
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.contains(['\r', '\n', '\0']) {
        return Err(Error::InvalidInput(
            "Enter one line of text to search sessions.",
        ));
    }
    let mut hits = Vec::new();
    for session in list(store, workspace, include_archived)? {
        if session.title.to_lowercase().contains(&query) {
            hits.push(SearchHit {
                session_id: session.id,
                title: session.title.clone(),
                turn_id: None,
                role: None,
                excerpt: session.title.clone(),
            });
        }
        Journal::new(store, session.id).visit(|message| {
            if let Some(line) = message
                .text
                .lines()
                .find(|line| line.to_lowercase().contains(&query))
            {
                hits.push(SearchHit {
                    session_id: session.id,
                    title: session.title.clone(),
                    turn_id: Some(message.turn_id),
                    role: Some(message.role),
                    excerpt: line.chars().take(512).collect(),
                });
            }
            hits.len() <= LIMIT
        })?;
        if hits.len() > LIMIT {
            break;
        }
    }
    let truncated = hits.len() > LIMIT;
    hits.truncate(LIMIT);
    Ok(SearchResults { hits, truncated })
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{tests::TestDirectory, workspaces};

    #[test]
    fn session_management_survives_restart_and_keeps_search_workspace_scoped() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let first = workspaces::open(&store, &temp.workspace("first")).unwrap();
        let second = workspaces::open(&store, &temp.workspace("second")).unwrap();
        let one = create(
            &store,
            first.id,
            RuntimeKind::Codex,
            "Original".into(),
            None,
        )
        .unwrap();
        let two = create(
            &store,
            second.id,
            RuntimeKind::Codex,
            "Shared title".into(),
            None,
        )
        .unwrap();
        assert_eq!(
            rename(&store, one.id, "  Shared title  ").unwrap().title,
            "Shared title"
        );
        assert!(matches!(
            rename(&store, one.id, " "),
            Err(Error::InvalidInput(_))
        ));
        let journal = Journal::new(&store, one.id);
        let lock = journal.reserve_turn().unwrap();
        let turn_id = Uuid::new_v4();
        journal
            .append(Message {
                turn_id,
                role: MessageRole::User,
                text: "Searchable fixture text".into(),
                at: now(),
                status: None,
            })
            .unwrap();
        assert!(matches!(
            archive(&store, one.id, true),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(delete(&store, one.id), Err(Error::Conflict(_))));
        drop(lock);
        let title_hits = search(&store, first.id, "SHARED", false).unwrap();
        assert_eq!(title_hits.hits.len(), 1);
        assert_eq!(title_hits.hits[0].session_id, one.id);
        assert!(title_hits.hits[0].turn_id.is_none());
        let hits = search(&store, first.id, " fixture ", false).unwrap();
        assert_eq!(hits.hits[0].turn_id, Some(turn_id));
        assert_eq!(hits.hits[0].role, Some(MessageRole::User));
        assert!(
            search(&store, second.id, "fixture", false)
                .unwrap()
                .hits
                .is_empty()
        );
        archive(&store, one.id, true).unwrap();
        let reopened = temp.store();
        assert!(list(&reopened, first.id, false).unwrap().is_empty());
        assert!(list(&reopened, first.id, true).unwrap()[0].archived);
        assert!(
            search(&reopened, first.id, "fixture", false)
                .unwrap()
                .hits
                .is_empty()
        );
        assert_eq!(
            search(&reopened, first.id, "fixture", true)
                .unwrap()
                .hits
                .len(),
            1
        );
        assert!(!archive(&reopened, one.id, false).unwrap().archived);
        assert_eq!(history(&reopened, one.id).unwrap()[0].turn_id, turn_id);
        delete(&reopened, one.id).unwrap();
        assert!(!journal.path().exists());
        assert!(matches!(
            history(&reopened, one.id),
            Err(Error::NotFound(_))
        ));
        assert!(list(&reopened, first.id, true).unwrap().is_empty());
        assert_eq!(list(&reopened, second.id, true).unwrap()[0].id, two.id);
    }
}
