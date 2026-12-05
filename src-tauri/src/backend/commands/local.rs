use tauri::{State, ipc::Channel};
use uuid::Uuid;

use super::{Backend, Result, run};
use crate::backend::{
    agents::RuntimeModel,
    git::{self, Branch, BranchEdit, Change, Commit, Worktree},
    runtimes::{self, RuntimeInfo, RuntimeProbe},
    sessions::{self, RuntimeKind, SearchResults, Session},
    terminal::TerminalEvent,
    workspaces,
};

#[tauri::command]
pub(super) async fn runtime_inventory(backend: State<'_, Backend>) -> Result<Vec<RuntimeInfo>> {
    run(backend, |backend| Ok(runtimes::inventory(&backend.store))).await
}

#[tauri::command]
pub(super) async fn runtime_has_api_key(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
) -> Result<bool> {
    run(backend, move |_| runtimes::has_api_key(kind)).await
}

/// Saves the key in the OS credential vault, or removes it when `key` is null.
#[tauri::command]
pub(super) async fn set_runtime_api_key(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
    key: Option<String>,
) -> Result<()> {
    run(backend, move |_| {
        runtimes::set_api_key(kind, key.as_deref())
    })
    .await
}

#[tauri::command]
pub(super) async fn list_runtime_models(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
) -> Result<Vec<RuntimeModel>> {
    run(backend, move |backend| {
        runtimes::models(&backend.store, kind)
    })
    .await
}

#[tauri::command]
pub(super) async fn probe_runtime(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
) -> Result<RuntimeProbe> {
    run(backend, move |backend| {
        runtimes::probe(&backend.store, kind)
    })
    .await
}

#[tauri::command]
pub(super) async fn install_runtime(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
) -> Result<RuntimeInfo> {
    run(backend, move |backend| {
        runtimes::install(&backend.store, kind)
    })
    .await
}

#[tauri::command]
pub(super) async fn start_runtime_sign_in(
    backend: State<'_, Backend>,
    kind: RuntimeKind,
    cols: u16,
    rows: u16,
    events: Channel<TerminalEvent>,
) -> Result<Uuid> {
    run(backend, move |backend| {
        let launch = runtimes::sign_in(&backend.store, kind)?;
        let directory = runtimes::setup_directory(&backend.store)?;
        backend
            .terminals
            .launch(&directory, cols, rows, Some(&launch), move |event| {
                events.send(event).is_ok()
            })
    })
    .await
}

#[tauri::command]
pub(super) async fn rename_session(
    backend: State<'_, Backend>,
    id: Uuid,
    title: String,
) -> Result<Session> {
    run(backend, move |backend| {
        sessions::rename(&backend.store, id, &title)
    })
    .await
}

#[tauri::command]
pub(super) async fn archive_session(
    backend: State<'_, Backend>,
    id: Uuid,
    archived: bool,
) -> Result<Session> {
    run(backend, move |backend| {
        sessions::archive(&backend.store, id, archived)
    })
    .await
}

#[tauri::command]
pub(super) async fn delete_session(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| sessions::delete(&backend.store, id)).await
}

#[tauri::command]
pub(super) async fn search_sessions(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    query: String,
    include_archived: Option<bool>,
) -> Result<SearchResults> {
    run(backend, move |backend| {
        sessions::search(
            &backend.store,
            workspace_id,
            &query,
            include_archived.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn search_standalone_sessions(
    backend: State<'_, Backend>,
    query: String,
    include_archived: Option<bool>,
) -> Result<SearchResults> {
    run(backend, move |backend| {
        sessions::search_standalone(&backend.store, &query, include_archived.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(super) async fn git_set_staged(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    paths: Vec<String>,
    staged: bool,
) -> Result<Vec<Change>> {
    run(backend, move |backend| {
        git::set_staged(
            &workspaces::root(&backend.store, workspace_id)?,
            &paths,
            staged,
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn git_stage_all(backend: State<'_, Backend>, workspace_id: Uuid) -> Result<()> {
    run(backend, move |backend| git::stage_all(&workspaces::root(&backend.store, workspace_id)?)).await
}

#[tauri::command]
pub(super) async fn git_commit(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    message: String,
) -> Result<Commit> {
    run(backend, move |backend| {
        git::commit(&workspaces::root(&backend.store, workspace_id)?, &message)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_commit_context(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<git::CommitContext> {
    run(backend, move |backend| {
        git::commit_context(&workspaces::root(&backend.store, workspace_id)?)
    }).await
}

#[tauri::command]
pub(super) async fn git_push_target(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Option<git::PushTarget>> {
    run(backend, move |backend| {
        git::push_target(&workspaces::root(&backend.store, workspace_id)?)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_push(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    target: git::PushTarget,
) -> Result<()> {
    run(backend, move |backend| {
        git::push(&workspaces::root(&backend.store, workspace_id)?, &target)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_branches(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Vec<Branch>> {
    run(backend, move |backend| {
        git::branches(&workspaces::root(&backend.store, workspace_id)?)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_edit_branch(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    edit: BranchEdit,
) -> Result<Vec<Branch>> {
    run(backend, move |backend| {
        git::edit_branch(&workspaces::root(&backend.store, workspace_id)?, edit)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_worktrees(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<Vec<Worktree>> {
    run(backend, move |backend| {
        git::worktrees(&workspaces::root(&backend.store, workspace_id)?)
    })
    .await
}

#[tauri::command]
pub(super) async fn git_create_worktree(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    path: String,
    branch: String,
    create_branch: bool,
) -> Result<Worktree> {
    run(backend, move |backend| {
        git::create_worktree(
            &workspaces::root(&backend.store, workspace_id)?,
            &path,
            &branch,
            create_branch,
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn git_remove_worktree(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    path: String,
) -> Result<Vec<Worktree>> {
    run(backend, move |backend| {
        git::remove_worktree(&workspaces::root(&backend.store, workspace_id)?, &path)
    })
    .await
}
