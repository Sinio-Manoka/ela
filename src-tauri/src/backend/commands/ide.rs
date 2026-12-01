use serde_json::Value;
use tauri::{State, ipc::Channel};
use uuid::Uuid;

use super::{Backend, Result, run};
use crate::backend::{
    agents::{self, AgentEvent, CatalogModel, Decision, Prompt},
    files::{self, FileText, Listing, SearchHit},
    git::{self, Change, Diff, DiffKind, Summary},
    language::{Feature, LanguageEvent, Position, ServerKind, Started},
    sessions::{self, Message, RuntimeKind, Session, TurnStatus},
    terminal::TerminalEvent,
    watch::WatchEvent,
    workspaces,
};

#[tauri::command]
pub(super) async fn create_session(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    runtime: RuntimeKind,
    title: String,
    provider_id: Option<Uuid>,
    model_id: Option<String>,
) -> Result<Session> {
    run(backend, move |backend| match model_id {
        None => sessions::create(&backend.store, workspace_id, runtime, title, provider_id),
        Some(model_id) => sessions::create_with_model(
            &backend.store,
            workspace_id,
            runtime,
            title,
            provider_id,
            Some(model_id),
        ),
    })
    .await
}

#[tauri::command]
pub(super) async fn create_standalone_session(
    backend: State<'_, Backend>,
    runtime: RuntimeKind,
    title: String,
    provider_id: Option<Uuid>,
    model_id: Option<String>,
) -> Result<Session> {
    run(backend, move |backend| match model_id {
        None => sessions::create_standalone(&backend.store, runtime, title, provider_id),
        Some(model_id) => sessions::create_standalone_with_model(
            &backend.store,
            runtime,
            title,
            provider_id,
            Some(model_id),
        ),
    })
    .await
}

#[tauri::command]
pub(super) async fn set_session_model(
    backend: State<'_, Backend>,
    id: Uuid,
    model_id: Option<String>,
) -> Result<Session> {
    run(backend, move |backend| {
        sessions::set_model(&backend.store, id, model_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn set_session_provider(
    backend: State<'_, Backend>,
    id: Uuid,
    runtime: RuntimeKind,
    provider_id: Option<Uuid>,
    model_id: Option<String>,
) -> Result<Session> {
    run(backend, move |backend| {
        sessions::set_provider(&backend.store, id, runtime, provider_id, model_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn list_provider_models(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Vec<CatalogModel>> {
    run(backend, move |backend| {
        agents::catalog(
            &backend.store,
            &workspaces::root(&backend.store, workspace_id)?,
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn list_sessions(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    include_archived: Option<bool>,
) -> Result<Vec<Session>> {
    run(backend, move |backend| {
        sessions::list(
            &backend.store,
            workspace_id,
            include_archived.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn list_standalone_sessions(
    backend: State<'_, Backend>,
    include_archived: Option<bool>,
) -> Result<Vec<Session>> {
    run(backend, move |backend| {
        sessions::list_standalone(&backend.store, include_archived.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(super) async fn move_session_to_scope(
    backend: State<'_, Backend>,
    id: Uuid,
    workspace_id: Option<Uuid>,
) -> Result<Session> {
    run(backend, move |backend| {
        sessions::move_to_scope(&backend.store, id, workspace_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn get_session_history(
    backend: State<'_, Backend>,
    id: Uuid,
) -> Result<Vec<Message>> {
    run(backend, move |backend| {
        sessions::history(&backend.store, id)
    })
    .await
}

#[tauri::command]
pub(super) async fn send_agent_prompt(
    backend: State<'_, Backend>,
    id: Uuid,
    mut prompt: Prompt,
    events: Channel<AgentEvent>,
) -> Result<TurnStatus> {
    run(backend, move |backend| {
        backend.attachment_sources.resolve_prompt(&mut prompt)?;
        backend.agents.send(
            &backend.store,
            &backend.providers,
            &backend.mcp,
            id,
            prompt,
            |event| events.send(event).is_ok(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn compact_agent_context(backend: State<'_, Backend>, id: Uuid) -> Result<TurnStatus> {
    run(backend, move |backend| backend.agents.compact(&backend.store, &backend.providers, id)).await
}

#[tauri::command]
pub(super) async fn cancel_agent_turn(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| backend.agents.cancel(id)).await
}

#[tauri::command]
pub(super) async fn answer_agent_approval(
    backend: State<'_, Backend>,
    id: Uuid,
    approval_id: Uuid,
    decision: Decision,
) -> Result<()> {
    run(backend, move |backend| {
        backend.agents.answer(id, approval_id, decision)
    })
    .await
}

#[tauri::command]
pub(super) async fn list_workspace_files(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    directory: Option<String>,
    offset: Option<usize>,
) -> Result<Listing<String>> {
    run(backend, move |backend| {
        files::list(
            &workspaces::root(&backend.store, workspace_id)?,
            directory.as_deref(),
            offset.unwrap_or(0),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn search_workspace(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    query: String,
) -> Result<Listing<SearchHit>> {
    run(backend, move |backend| {
        files::search(&workspaces::root(&backend.store, workspace_id)?, &query)
    })
    .await
}

#[tauri::command]
pub(super) async fn project_reference_paths(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    query: String,
    limit: Option<usize>,
) -> Result<files::ReferenceResults> {
    run(backend, move |backend| {
        Ok(backend.references.find(&workspaces::root(&backend.store, workspace_id)?, &query, limit.unwrap_or(24)))
    })
    .await
}

#[tauri::command]
pub(super) async fn project_reference_context(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    path: String,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Result<Option<String>> {
    run(backend, move |backend| {
        files::reference_context(
            &workspaces::root(&backend.store, workspace_id)?,
            &path,
            start_line,
            end_line,
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn read_workspace_file(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    path: String,
) -> Result<FileText> {
    run(backend, move |backend| {
        files::read(&workspaces::root(&backend.store, workspace_id)?, &path)
    })
    .await
}

#[tauri::command]
pub(super) async fn write_workspace_file(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    path: String,
    text: String,
    expected_revision: Option<String>,
) -> Result<FileText> {
    run(backend, move |backend| {
        files::write(
            &backend.store,
            workspace_id,
            &path,
            text,
            expected_revision.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn start_workspace_watch(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    events: Channel<WatchEvent>,
) -> Result<Uuid> {
    run(backend, move |backend| {
        let root = workspaces::root(&backend.store, workspace_id)?;
        let indexed_root = root.clone();
        let references = backend.references.clone();
        backend.watches.start(
            root,
            workspace_id,
            move |event| {
                if matches!(event, WatchEvent::Changed { .. }) {
                    references.invalidate(&indexed_root);
                }
                events.send(event).is_ok()
            },
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn stop_workspace_watch(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| {
        backend.watches.stop(id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(super) async fn git_status(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Vec<Change>> {
    run(backend, move |backend| {
        git::status(&workspaces::root(&backend.store, workspace_id)?)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_summary(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Summary> {
    run(backend, move |backend| {
        git::summary(&workspaces::root(&backend.store, workspace_id)?)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_diff(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    kind: DiffKind,
    path: Option<String>,
    original_path: Option<String>,
) -> Result<Diff> {
    run(backend, move |backend| {
        git::diff(
            &workspaces::root(&backend.store, workspace_id)?,
            kind,
            path.as_deref(),
            original_path.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn git_file_context(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    kind: DiffKind,
    path: String,
) -> Result<Option<String>> {
    run(backend, move |backend| {
        git::file_context(
            &workspaces::root(&backend.store, workspace_id)?,
            kind,
            &path,
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn start_terminal(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    cols: u16,
    rows: u16,
    events: Channel<TerminalEvent>,
) -> Result<Uuid> {
    run(backend, move |backend| {
        backend.terminals.start(
            &workspaces::root(&backend.store, workspace_id)?,
            cols,
            rows,
            move |event| events.send(event).is_ok(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn write_terminal(
    backend: State<'_, Backend>,
    id: Uuid,
    data: String,
) -> Result<()> {
    run(backend, move |backend| backend.terminals.write(id, data)).await
}

#[tauri::command]
pub(super) async fn resize_terminal(
    backend: State<'_, Backend>,
    id: Uuid,
    cols: u16,
    rows: u16,
) -> Result<()> {
    run(backend, move |backend| {
        backend.terminals.resize(id, cols, rows)
    })
    .await
}

#[tauri::command]
pub(super) async fn close_terminal(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| backend.terminals.close(id)).await
}

#[tauri::command]
pub(super) async fn start_language_server(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    kind: ServerKind,
    events: Channel<LanguageEvent>,
) -> Result<Started> {
    run(backend, move |backend| {
        backend.language.start(
            workspaces::root(&backend.store, workspace_id)?,
            kind,
            move |event| events.send(event).is_ok(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn stop_language_server(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| backend.language.stop(id)).await
}

#[tauri::command]
pub(super) async fn open_language_document(
    backend: State<'_, Backend>,
    id: Uuid,
    path: String,
    language_id: String,
    text: String,
) -> Result<()> {
    run(backend, move |backend| {
        backend
            .language
            .open_document(id, &path, &language_id, text)
    })
    .await
}

#[tauri::command]
pub(super) async fn change_language_document(
    backend: State<'_, Backend>,
    id: Uuid,
    path: String,
    text: String,
    expected_version: i32,
) -> Result<i32> {
    run(backend, move |backend| {
        backend
            .language
            .change_document(id, &path, text, expected_version)
    })
    .await
}

#[tauri::command]
pub(super) async fn save_language_document(
    backend: State<'_, Backend>,
    id: Uuid,
    path: String,
) -> Result<()> {
    run(backend, move |backend| {
        backend.language.save_document(id, &path)
    })
    .await
}

#[tauri::command]
pub(super) async fn close_language_document(
    backend: State<'_, Backend>,
    id: Uuid,
    path: String,
) -> Result<()> {
    run(backend, move |backend| {
        backend.language.close_document(id, &path)
    })
    .await
}

#[tauri::command]
pub(super) async fn query_language_server(
    backend: State<'_, Backend>,
    id: Uuid,
    path: String,
    feature: Feature,
    position: Option<Position>,
) -> Result<Value> {
    run(backend, move |backend| {
        backend.language.query(id, &path, feature, position)
    })
    .await
}
