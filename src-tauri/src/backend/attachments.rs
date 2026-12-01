use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::Serialize;
use uuid::Uuid;

use super::{
    agents::{
        FileAttachment, Prompt, is_sensitive_attachment_name, is_supported_text_attachment_name,
    },
    error::{Error, Result},
    sessions::{self, MessageRole},
    store::Store,
};

const MAX_SOURCES: usize = 512;

#[derive(Clone, Default)]
pub(super) struct AttachmentSources(Arc<Mutex<HashMap<Uuid, PathBuf>>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SelectedAttachment {
    pub id: Uuid,
    pub name: String,
    pub size: u64,
}

pub(super) fn window_drop(
    event: &tauri::WindowEvent,
) -> Option<(Vec<PathBuf>, tauri::PhysicalPosition<f64>)> {
    match event {
        tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => {
            Some((paths.clone(), *position))
        }
        _ => None,
    }
}

fn inspect(path: &Path) -> Result<(PathBuf, String, u64)> {
    let path = dunce::canonicalize(path)?;
    let metadata = fs::metadata(&path)?;
    if !metadata.is_file() {
        return Err(Error::InvalidInput("Only files can be attached."));
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::InvalidInput(
            "The attachment has an invalid filename.",
        ))?
        .to_owned();
    if is_sensitive_attachment_name(&name) {
        return Err(Error::InvalidInput(
            "Files that may contain credentials cannot be attached.",
        ));
    }
    let pdf = name.to_ascii_lowercase().ends_with(".pdf");
    if !pdf && !is_supported_text_attachment_name(&name) {
        return Err(Error::InvalidInput(
            "Only supported text files and PDFs can be attached.",
        ));
    }
    Ok((path, name, metadata.len()))
}

fn check_size(name: &str, size: u64) -> Result<()> {
    let limit = if name.to_ascii_lowercase().ends_with(".pdf") {
        10 * 1024 * 1024
    } else {
        512 * 1024
    };
    if size > limit {
        return Err(Error::InvalidInput("The selected attachment is too large."));
    }
    Ok(())
}

impl AttachmentSources {
    pub fn release(&self, ids: &[Uuid]) -> Result<()> {
        let mut sources = self
            .0
            .lock()
            .map_err(|error| Error::Storage(error.to_string()))?;
        for id in ids {
            sources.remove(id);
        }
        Ok(())
    }

    pub fn register(&self, paths: &[PathBuf]) -> Result<Vec<SelectedAttachment>> {
        if paths.len() > 12 {
            return Err(Error::InvalidInput(
                "Attach no more than 12 files to one message.",
            ));
        }
        let files = paths
            .iter()
            .map(|path| {
                let result = inspect(path)?;
                check_size(&result.1, result.2)?;
                Ok(result)
            })
            .collect::<Result<Vec<_>>>()?;
        let mut sources = self
            .0
            .lock()
            .map_err(|error| Error::Storage(error.to_string()))?;
        if sources.len() + files.len() > MAX_SOURCES {
            return Err(Error::Unavailable(
                "Too many attachments have been selected. Restart Ela to clear unused selections."
                    .into(),
            ));
        }
        Ok(files
            .into_iter()
            .map(|(path, name, size)| {
                let id = Uuid::new_v4();
                sources.insert(id, path);
                SelectedAttachment { id, name, size }
            })
            .collect())
    }

    pub fn read(&self, id: Uuid) -> Result<Vec<u8>> {
        let path = self
            .0
            .lock()
            .map_err(|error| Error::Storage(error.to_string()))?
            .get(&id)
            .cloned()
            .ok_or(Error::NotFound(
                "The selected attachment is no longer available.",
            ))?;
        let (resolved, name, size) = inspect(&path)?;
        check_size(&name, size)?;
        if resolved != path {
            return Err(Error::Conflict(
                "The selected attachment has moved or changed location.",
            ));
        }
        let mut bytes = Vec::new();
        File::open(&path)?.take(size + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != size {
            return Err(Error::Conflict(
                "The attachment changed while it was being read.",
            ));
        }
        Ok(bytes)
    }

    pub fn resolve_prompt(&self, prompt: &mut Prompt) -> Result<()> {
        if prompt.attachment_source_ids.is_empty() {
            return Ok(());
        }
        if prompt.attachment_source_ids.len() != prompt.attachments.len() {
            return Err(Error::InvalidInput(
                "Attachment source information is invalid.",
            ));
        }
        let sources = self
            .0
            .lock()
            .map_err(|error| Error::Storage(error.to_string()))?;
        prompt.resolved_sources = prompt
            .attachment_source_ids
            .iter()
            .zip(&prompt.attachments)
            .map(|(id, attachment)| {
                let Some(id) = id else { return Ok(None) };
                let path = sources.get(id).ok_or(Error::NotFound(
                    "The selected attachment is no longer available.",
                ))?;
                let (resolved, name, _) = inspect(path)?;
                let expected = match attachment {
                    FileAttachment::Text { name, .. } | FileAttachment::Pdf { name, .. } | FileAttachment::Image { name, .. } => name,
                };
                if resolved != *path || name != *expected {
                    return Err(Error::Conflict(
                        "The selected attachment has moved or changed location.",
                    ));
                }
                Ok(Some(resolved))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(())
    }
}

pub(super) fn linked_pdf(
    store: &Store,
    session_id: Uuid,
    turn_id: Uuid,
    index: usize,
) -> Result<(String, PathBuf)> {
    let history = sessions::history(store, session_id)?;
    let attachment = history
        .iter()
        .find(|message| message.turn_id == turn_id && message.role == MessageRole::User)
        .and_then(|message| message.attachments.get(index))
        .ok_or(Error::NotFound("Attachment not found."))?;
    if attachment.mime_type != "application/pdf"
        || !attachment.name.to_ascii_lowercase().ends_with(".pdf")
    {
        return Err(Error::InvalidInput(
            "Only PDF attachments can be opened here.",
        ));
    }
    let key = format!("{session_id}:{turn_id}:{index}");
    let linked = store.read(|data| Ok(data.attachment_links.get(&key).cloned()))?;
    let path = linked
        .or_else(|| attachment.source_path.clone())
        .ok_or(Error::NotFound(
            "The original PDF location was not saved. Attach the file again to open it.",
        ))?;
    Ok((attachment.name.clone(), path))
}

pub(super) fn validate_link(path: &Path, name: &str) -> Result<PathBuf> {
    let (resolved, actual, _) = inspect(path)?;
    if resolved != path || actual != name {
        return Err(Error::Conflict(
            "The original PDF has moved or is no longer available.",
        ));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        agents::{FileAttachment, Prompt},
        sessions::{Journal, Message, MessageAttachment, RuntimeKind},
        tests::TestDirectory,
    };

    #[test]
    fn window_drop_registers_synthetic_pdf_for_the_composer() {
        let temp = TestDirectory::new();
        let root = temp.workspace("drop");
        let path = Path::new(&root).join("example.pdf");
        fs::write(&path, b"%PDF-1.4 synthetic").unwrap();
        let event = tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
            paths: vec![path],
            position: tauri::PhysicalPosition::new(120.0, 340.0),
        });
        let (paths, position) = window_drop(&event).unwrap();
        let sources = AttachmentSources::default();
        let selected = sources.register(&paths).unwrap();
        assert_eq!((position.x, position.y), (120.0, 340.0));
        assert_eq!(selected[0].name, "example.pdf");
        assert_eq!(sources.read(selected[0].id).unwrap(), b"%PDF-1.4 synthetic");
        assert!(window_drop(&tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Leave)).is_none());
    }

    #[test]
    fn only_selected_sources_can_be_read_and_bound_to_prompts() {
        let temp = TestDirectory::new();
        let root = temp.workspace("selected-files");
        let pdf = Path::new(&root).join("example.pdf");
        fs::write(&pdf, b"%PDF-1.4 synthetic").unwrap();
        let sources = AttachmentSources::default();
        let selected = sources.register(&[pdf.clone()]).unwrap();
        assert_eq!(sources.read(selected[0].id).unwrap(), b"%PDF-1.4 synthetic");
        assert!(sources.read(Uuid::new_v4()).is_err());
        let mut prompt = Prompt {
            text: "Read this".into(),
            include_global_memory: false,
            include_workspace_memory: false,
            attachments: vec![FileAttachment::Pdf {
                project_reference: None,
                name: "example.pdf".into(),
                data: "JVBERi0xLjQK".into(),
                content: String::new(),
                page_images: Vec::new(),
                scanned_pages: Vec::new(),
                page_count: 1,
                text_truncated: false,
                image_pages_truncated: true,
            }],
            attachment_source_ids: vec![Some(selected[0].id)],
            resolved_sources: Vec::new(),
            effort: None,
            read_only_workspace: false,
        };
        sources.resolve_prompt(&mut prompt).unwrap();
        assert_eq!(
            prompt.resolved_sources[0],
            Some(dunce::canonicalize(pdf).unwrap())
        );
        prompt.attachment_source_ids = vec![Some(Uuid::new_v4())];
        assert!(sources.resolve_prompt(&mut prompt).is_err());
        sources.release(&[selected[0].id]).unwrap();
        assert!(sources.read(selected[0].id).is_err());
    }

    #[test]
    fn saved_links_survive_reload_and_missing_locations_report_an_error() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let root = temp.workspace("links");
        let pdf = Path::new(&root).join("document.pdf");
        fs::write(&pdf, b"%PDF synthetic").unwrap();
        let session =
            sessions::create_standalone(&store, RuntimeKind::Copilot, "Links".into(), None)
                .unwrap();
        let journal = Journal::new(&store, session.id);
        let _lock = journal.reserve_turn().unwrap();
        let turn_id = Uuid::new_v4();
        journal
            .append(Message {
                turn_id,
                role: MessageRole::User,
                text: "Read this".into(),
                at: 1,
                status: None,
                attachments: vec![MessageAttachment {
                    name: "document.pdf".into(),
                    mime_type: "application/pdf".into(),
                    size: 14,
                    source_path: None,
                    project_reference: None,
                }],
                trace: Vec::new(),
            })
            .unwrap();
        assert!(matches!(
            linked_pdf(&store, session.id, turn_id, 0),
            Err(Error::NotFound(_))
        ));
        let path = dunce::canonicalize(pdf).unwrap();
        store
            .update(|data| {
                data.attachment_links
                    .insert(format!("{}:{}:0", session.id, turn_id), path.clone());
                Ok(())
            })
            .unwrap();
        assert_eq!(
            linked_pdf(&temp.store(), session.id, turn_id, 0).unwrap().1,
            path
        );
        assert!(validate_link(&path, "other.pdf").is_err());
        assert!(linked_pdf(&store, session.id, turn_id, 1).is_err());
    }
}
