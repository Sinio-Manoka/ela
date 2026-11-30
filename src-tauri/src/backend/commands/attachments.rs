use std::path::PathBuf;

use serde::Deserialize;
use tauri::{AppHandle, Runtime, State, ipc::Response};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use super::{Backend, Error, Result, run};
use crate::backend::attachments::{self, SelectedAttachment};

#[tauri::command]
pub(super) async fn pick_chat_attachments<R: Runtime>(
    app: AppHandle<R>,
    backend: State<'_, Backend>,
) -> Result<Vec<SelectedAttachment>> {
    run(backend, move |backend| {
        let Some(files) = app.dialog().file().blocking_pick_files() else {
            return Ok(Vec::new());
        };
        let paths = files
            .into_iter()
            .map(|file| {
                file.into_path()
                    .map_err(|error| Error::Unavailable(error.to_string()))
            })
            .collect::<Result<Vec<PathBuf>>>()?;
        backend.attachment_sources.register(&paths)
    })
    .await
}

#[tauri::command]
pub(super) async fn read_chat_attachment(
    backend: State<'_, Backend>,
    id: Uuid,
) -> Result<Response> {
    let bytes = run(backend, move |backend| backend.attachment_sources.read(id)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub(super) async fn release_chat_attachments(
    backend: State<'_, Backend>,
    ids: Vec<Uuid>,
) -> Result<()> {
    run(backend, move |backend| {
        backend.attachment_sources.release(&ids)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum AttachmentAction {
    Open,
    Reveal,
}

#[tauri::command]
pub(super) async fn act_on_pdf_attachment<R: Runtime>(
    app: AppHandle<R>,
    backend: State<'_, Backend>,
    session_id: Uuid,
    turn_id: Uuid,
    index: usize,
    action: AttachmentAction,
) -> Result<()> {
    run(backend, move |backend| {
        let (name, path) = attachments::linked_pdf(&backend.store, session_id, turn_id, index)?;
        let path = attachments::validate_link(&path, &name)?;
        match action {
            AttachmentAction::Open => app
                .opener()
                .open_path(path.to_string_lossy().into_owned(), None::<String>),
            AttachmentAction::Reveal => app.opener().reveal_item_in_dir(path),
        }
        .map_err(|error| Error::Unavailable(error.to_string()))
    })
    .await
}
