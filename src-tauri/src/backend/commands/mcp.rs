use tauri::{AppHandle, Runtime, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use super::super::{Backend, error::{Error, Result}, mcp::{Server, Settings, View}};

#[tauri::command]
pub(super) async fn list_mcp_servers(backend: State<'_, Backend>) -> Result<Vec<View>> {
    backend.mcp.list()
}

#[tauri::command]
pub(super) async fn save_mcp_server(backend: State<'_, Backend>, id: Option<Uuid>, settings: Settings) -> Result<Server> {
    backend.mcp.save(id, settings)
}

#[tauri::command]
pub(super) async fn remove_mcp_server(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    backend.mcp.remove(id)
}

#[tauri::command]
pub(super) async fn check_mcp_server(backend: State<'_, Backend>, id: Uuid) -> Result<usize> {
    backend.mcp.check(id).await
}

#[tauri::command]
pub(super) async fn set_mcp_token(backend: State<'_, Backend>, id: Uuid, token: Option<String>) -> Result<()> {
    backend.mcp.set_token(id, token)
}

#[tauri::command]
pub(super) async fn sign_in_mcp_server<R: Runtime>(backend: State<'_, Backend>, app: AppHandle<R>, id: Uuid) -> Result<()> {
    backend.mcp.sign_in(id, |url| app.opener().open_url(url, None::<&str>)
        .map_err(|_| Error::Unavailable("Could not open the MCP sign-in page in your browser.".into()))).await
}

#[tauri::command]
pub(super) async fn cancel_mcp_sign_in(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    backend.mcp.cancel_sign_in(id);
    Ok(())
}

#[tauri::command]
pub(super) async fn sign_out_mcp_server(backend: State<'_, Backend>, id: Uuid) -> Result<()> {
    backend.mcp.sign_out(id)
}
