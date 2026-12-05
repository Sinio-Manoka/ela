mod attachments;
mod ide;
mod local;
mod mcp;

use std::{collections::BTreeSet, sync::OnceLock};

use tauri::{AppHandle, Runtime, State, ipc::Invoke};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use super::{
    Backend,
    code_graph,
    error::{Error, Result},
    memory::{self, Edit, Graph, Graphs, Scope},
    permissions::{
        self, PermissionMode, PermissionScope, PermissionView, RuleAction, ToolCategory,
    },
    providers::{AgentDefault, Provider, ProviderSettings, ProviderState},
    sessions::{self, RevertResult, RuntimeKind},
    workspaces::{self, Workspace, WorkspaceCatalog},
};

pub(crate) fn invoke_handler<R: Runtime>() -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        list_workspaces,
        open_workspace,
        open_workspace_folder,
        select_workspace,
        rename_workspace,
        archive_workspace,
        get_memory_graph,
        get_knowledge_settings,
        set_knowledge_settings,
        install_knowledge_model,
        view_memory_graphs,
        search_memory_graph,
        query_code_graph,
        code_graph_overview,
        code_graph_status,
        apply_memory_graph_edits,
        list_providers,
        save_provider,
        select_provider,
        set_default_agent,
        set_default_effort,
        remove_provider,
        provider_has_api_key,
        set_provider_api_key,
        local::runtime_inventory,
        local::probe_runtime,
        local::install_runtime,
        local::start_runtime_sign_in,
        local::runtime_has_api_key,
        local::set_runtime_api_key,
        ide::list_provider_models,
        local::list_runtime_models,
        ide::set_session_model,
        ide::set_session_provider,
        ide::create_session,
        ide::create_standalone_session,
        ide::list_sessions,
        ide::list_standalone_sessions,
        ide::move_session_to_scope,
        ide::get_session_history,
        local::rename_session,
        local::archive_session,
        local::delete_session,
        local::search_sessions,
        local::search_standalone_sessions,
        ide::send_agent_prompt,
        ide::compact_agent_context,
        attachments::pick_chat_attachments,
        attachments::read_chat_attachment,
        attachments::release_chat_attachments,
        attachments::act_on_pdf_attachment,
        ide::cancel_agent_turn,
        ide::answer_agent_approval,
        ide::list_workspace_files,
        ide::search_workspace,
        ide::read_workspace_file,
        ide::project_reference_paths,
        ide::project_reference_context,
        ide::write_workspace_file,
        ide::start_workspace_watch,
        ide::stop_workspace_watch,
        ide::git_status,
        ide::git_summary,
        ide::git_diff,
        ide::git_file_context,
        local::git_set_staged,
        local::git_stage_all,
        local::git_commit,
        local::git_commit_context,
        local::git_push_target,
        local::git_push,
        local::git_branches,
        local::git_edit_branch,
        local::git_worktrees,
        local::git_create_worktree,
        local::git_remove_worktree,
        ide::start_terminal,
        ide::write_terminal,
        ide::resize_terminal,
        ide::close_terminal,
        ide::start_language_server,
        ide::stop_language_server,
        ide::open_language_document,
        ide::change_language_document,
        ide::save_language_document,
        ide::close_language_document,
        ide::query_language_server,
        list_system_fonts,
        get_permissions,
        set_permission_mode,
        add_permission_rule,
        remove_permission_rule,
        revert_session_turn,
        export_theme_json,
        mcp::list_mcp_servers,
        mcp::save_mcp_server,
        mcp::remove_mcp_server,
        mcp::check_mcp_server,
        mcp::set_mcp_token,
        mcp::sign_in_mcp_server,
        mcp::cancel_mcp_sign_in,
        mcp::sign_out_mcp_server,
    ]
}

#[tauri::command]
async fn export_theme_json<R: Runtime>(app: AppHandle<R>, json: String) -> Result<bool> {
    if json.len() > 1024 * 1024 {
        return Err(Error::InvalidInput("The theme JSON is too large."));
    }
    let _: serde_json::Value = serde_json::from_str(&json)
        .map_err(|_| Error::InvalidInput("The theme JSON is invalid."))?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("JSON", &["json"])
            .set_file_name("ela-theme.json")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file
            .into_path()
            .map_err(|error| Error::Unavailable(error.to_string()))?;
        std::fs::write(path, json)?;
        Ok(true)
    })
    .await
    .map_err(|error| Error::Storage(error.to_string()))?
}

async fn run<T: Send + 'static>(
    backend: State<'_, Backend>,
    operation: impl FnOnce(Backend) -> Result<T> + Send + 'static,
) -> Result<T> {
    let backend = backend.inner().clone();
    tauri::async_runtime::spawn_blocking(move || operation(backend))
        .await
        .map_err(|error| Error::Storage(error.to_string()))?
}

#[tauri::command]
async fn list_workspaces(backend: State<'_, Backend>) -> Result<WorkspaceCatalog> {
    run(backend, |backend| {
        let catalog = workspaces::list(&backend.store)?;
        if let Some(id) = catalog.active_workspace_id
            && let Ok(root) = code_graph::allowed_root(&backend.store, id)
        {
            backend.mcp.code_graphs.warm(&root);
        }
        Ok(catalog)
    }).await
}

#[tauri::command]
async fn open_workspace(backend: State<'_, Backend>, path: String) -> Result<Workspace> {
    run(backend, move |backend| {
        let workspace = workspaces::open(&backend.store, &path)?;
        if let Ok(root) = code_graph::allowed_root(&backend.store, workspace.id) {
            backend.mcp.code_graphs.warm(&root);
        }
        Ok(workspace)
    })
    .await
}

#[tauri::command]
async fn open_workspace_folder<R: Runtime>(
    app: AppHandle<R>,
    backend: State<'_, Backend>,
    id: Uuid,
) -> Result<()> {
    let path = run(backend, move |backend| workspaces::root(&backend.store, id)).await?;
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| Error::Runtime(error.to_string()))
}

#[tauri::command]
async fn select_workspace(backend: State<'_, Backend>, id: Option<Uuid>) -> Result<()> {
    run(backend, move |backend| {
        workspaces::select(&backend.store, id)?;
        if let Some(id) = id && let Ok(root) = code_graph::allowed_root(&backend.store, id) {
            backend.mcp.code_graphs.warm(&root);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn rename_workspace(
    backend: State<'_, Backend>,
    id: Uuid,
    name: String,
) -> Result<Workspace> {
    run(backend, move |backend| {
        workspaces::rename(&backend.store, id, &name)
    })
    .await
}

#[tauri::command]
async fn archive_workspace(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| {
        let root = workspaces::root(&backend.store, id).ok();
        workspaces::archive(&backend.store, id)?;
        if let Some(root) = root { backend.mcp.code_graphs.forget(&root); }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn get_memory_graph(backend: State<'_, Backend>, scope: Scope) -> Result<Graph> {
    run(backend, move |backend| memory::get(&backend.store, scope)).await
}

#[derive(serde::Serialize)]
struct KnowledgeSettingsView {
    settings: memory::Settings,
    models: Vec<memory::models::ModelInfo>,
}

#[tauri::command]
async fn get_knowledge_settings(backend: State<'_, Backend>) -> Result<KnowledgeSettingsView> {
    run(backend, |backend| {
        Ok(KnowledgeSettingsView {
            settings: memory::settings(&backend.store)?,
            models: memory::models::list(&backend.store),
        })
    })
    .await
}

#[tauri::command]
async fn set_knowledge_settings(
    backend: State<'_, Backend>,
    settings: memory::Settings,
) -> Result<memory::Settings> {
    run(backend, move |backend| {
        let settings = memory::set_settings(&backend.store, settings)?;
        if !settings.enabled || !settings.project {
            backend.mcp.code_graphs.clear();
        }
        Ok(settings)
    })
    .await
}

#[tauri::command]
async fn install_knowledge_model(
    backend: State<'_, Backend>,
    id: memory::models::ModelId,
) -> Result<()> {
    memory::models::install(&backend.store, id).await
}

#[tauri::command]
async fn view_memory_graphs(
    backend: State<'_, Backend>,
    workspace_id: Option<Uuid>,
) -> Result<Graphs> {
    run(backend, move |backend| {
        memory::view(&backend.store, workspace_id)
    })
    .await
}

#[tauri::command]
async fn search_memory_graph(
    backend: State<'_, Backend>,
    scope: Scope,
    query: String,
) -> Result<Graph> {
    run(backend, move |backend| {
        memory::search(&backend.store, scope, &query)
    })
    .await
}

#[tauri::command]
async fn query_code_graph(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    query: String,
    path: Option<String>,
    relationship_offset: Option<usize>,
) -> Result<code_graph::Search> {
    run(backend, move |backend| {
        let root = code_graph::allowed_root(&backend.store, workspace_id)?;
        backend.mcp.code_graphs.search(&root, code_graph::Request {
            query: Some(query), path, relationship_offset: relationship_offset.unwrap_or_default(),
            ..Default::default()
        }, false)
    })
    .await
}

#[tauri::command]
async fn code_graph_status(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
) -> Result<code_graph::Status> {
    run(backend, move |backend| {
        let root = code_graph::allowed_root(&backend.store, workspace_id)?;
        Ok(backend.mcp.code_graphs.status(&root))
    }).await
}

#[tauri::command]
async fn code_graph_overview(
    backend: State<'_, Backend>,
    workspace_id: Uuid,
    query: String,
    offset: Option<usize>,
) -> Result<code_graph::Overview> {
    run(backend, move |backend| {
        let root = code_graph::allowed_root(&backend.store, workspace_id)?;
        backend.mcp.code_graphs.overview(&root, &query, offset.unwrap_or_default())
    }).await
}

#[tauri::command]
async fn apply_memory_graph_edits(
    backend: State<'_, Backend>,
    scope: Scope,
    edits: Vec<Edit>,
    expected_revision: u64,
) -> Result<Graph> {
    run(backend, move |backend| {
        memory::apply(&backend.store, scope, edits, expected_revision)
    })
    .await
}

#[tauri::command]
async fn list_providers(backend: State<'_, Backend>) -> Result<ProviderState> {
    run(backend, |backend| backend.providers.list()).await
}

#[tauri::command]
async fn save_provider(
    backend: State<'_, Backend>,
    id: Option<Uuid>,
    settings: ProviderSettings,
    key: Option<String>,
) -> Result<Provider> {
    run(backend, move |backend| {
        backend
            .providers
            .verify_and_save(id, settings, key.as_deref(), |binding| {
                super::agents::test_connection(&backend.store, binding)
            })
    })
    .await
}

#[tauri::command]
async fn select_provider(backend: State<'_, Backend>, id: Option<Uuid>) -> Result<()> {
    run(backend, move |backend| backend.providers.select(id)).await
}

#[tauri::command]
async fn set_default_agent(backend: State<'_, Backend>, selection: AgentDefault) -> Result<()> {
    run(backend, move |backend| {
        backend.providers.set_default_agent(selection)
    })
    .await
}

#[tauri::command]
async fn set_default_effort(
    backend: State<'_, Backend>,
    runtime: RuntimeKind,
    provider_id: Option<Uuid>,
    effort: String,
) -> Result<()> {
    run(backend, move |backend| {
        backend
            .providers
            .set_default_effort(runtime, provider_id, effort)
    })
    .await
}

#[tauri::command]
async fn remove_provider(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    run(backend, move |backend| backend.providers.remove(id)).await
}

#[tauri::command]
async fn provider_has_api_key(backend: State<'_, Backend>, id: Uuid) -> Result<bool> {
    run(backend, move |backend| backend.providers.has_key(id)).await
}

#[tauri::command]
async fn set_provider_api_key(
    backend: State<'_, Backend>,
    id: Uuid,
    key: Option<String>,
) -> Result<()> {
    run(backend, move |backend| {
        backend.providers.set_key(id, key.as_deref())
    })
    .await
}

#[tauri::command]
async fn get_permissions(
    backend: State<'_, Backend>,
    scope: PermissionScope,
) -> Result<PermissionView> {
    run(backend, move |backend| {
        permissions::get(&backend.store, scope)
    })
    .await
}

#[tauri::command]
async fn set_permission_mode(
    backend: State<'_, Backend>,
    scope: PermissionScope,
    mode: Option<PermissionMode>,
) -> Result<PermissionView> {
    run(backend, move |backend| {
        permissions::set_mode(&backend.store, scope, mode)
    })
    .await
}

#[tauri::command]
async fn add_permission_rule(
    backend: State<'_, Backend>,
    scope: PermissionScope,
    action: RuleAction,
    tool: ToolCategory,
    pattern: Option<String>,
    note: Option<String>,
) -> Result<PermissionView> {
    run(backend, move |backend| {
        permissions::add_rule(&backend.store, scope, action, tool, pattern, note)
    })
    .await
}

#[tauri::command]
async fn remove_permission_rule(
    backend: State<'_, Backend>,
    scope: PermissionScope,
    rule_id: Uuid,
) -> Result<PermissionView> {
    run(backend, move |backend| {
        permissions::remove_rule(&backend.store, scope, rule_id)
    })
    .await
}

#[tauri::command]
async fn revert_session_turn(
    backend: State<'_, Backend>,
    session_id: Uuid,
    turn_id: Uuid,
    restore_files: bool,
) -> Result<RevertResult> {
    run(backend, move |backend| {
        sessions::revert_turn(&backend.store, session_id, turn_id, restore_files)
    })
    .await
}

#[tauri::command]
async fn list_system_fonts() -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(|| {
        static FONTS: OnceLock<Vec<String>> = OnceLock::new();
        FONTS
            .get_or_init(|| {
                let mut db = fontdb::Database::new();
                db.load_system_fonts();
                let mut families = BTreeSet::new();
                for face in db.faces() {
                    for (name, _) in &face.families {
                        let name = name.trim();
                        if !name.is_empty() && !name.starts_with('@') {
                            families.insert(name.to_owned());
                        }
                    }
                }
                families.into_iter().collect()
            })
            .clone()
    })
    .await
    .map_err(|error| Error::Runtime(error.to_string()))
}
