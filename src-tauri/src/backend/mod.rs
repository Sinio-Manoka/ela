mod agents;
mod attachments;
mod checkpoints;
mod commands;
mod credentials;
mod error;
mod files;
mod git;
mod language;
mod memory;
mod mcp;
mod permissions;
mod process;
mod providers;
mod rpc;
mod runtimes;
mod sessions;
mod store;
mod terminal;
mod watch;
mod workspaces;

use std::path::PathBuf;

use tauri::{Emitter, Manager};

use self::{providers::ProviderService, store::Store};

#[derive(Clone)]
struct Backend {
    store: Store,
    providers: ProviderService,
    agents: agents::Agents,
    language: language::LanguageServers,
    terminals: terminal::Terminals,
    watches: watch::Watches,
    attachment_sources: attachments::AttachmentSources,
    references: files::ReferenceIndex,
    knowledge_search: memory::Search,
    mcp: mcp::Hub,
}

pub(crate) fn install(app: &mut tauri::App) -> tauri::Result<()> {
    let directory = app.path().app_local_data_dir()?;
    app.manage(Backend::new(directory));
    if let Some(window) = app.get_webview_window("main") {
        let handle = window.clone();
        window.on_window_event(move |event| {
            if let Some((paths, position)) = attachments::window_drop(event) {
                let sources = handle.state::<Backend>().attachment_sources.clone();
                let handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let result = tauri::async_runtime::spawn_blocking(move || sources.register(&paths)).await;
                    let payload = match result {
                        Ok(Ok(files)) => serde_json::json!({ "files": files, "position": { "x": position.x, "y": position.y } }),
                        Ok(Err(error)) => serde_json::json!({ "error": error, "position": { "x": position.x, "y": position.y } }),
                        Err(error) => serde_json::json!({ "error": { "message": format!("Could not process dropped attachments: {error}") }, "position": { "x": position.x, "y": position.y } }),
                    };
                    if let Err(error) = handle.emit("ela://attachment-drop", payload) {
                        tracing::warn!(?error, "Could not report dropped attachments");
                    }
                });
            }
        });
    }
    Ok(())
}

impl Backend {
    fn new(directory: PathBuf) -> Self {
        let store = Store::new(directory);
        let knowledge_search = memory::Search::default();
        Self {
            providers: ProviderService::new(store.clone()),
            agents: agents::Agents::default(),
            language: language::LanguageServers::default(),
            terminals: terminal::Terminals::default(),
            watches: watch::Watches::default(),
            attachment_sources: attachments::AttachmentSources::default(),
            references: files::ReferenceIndex::default(),
            mcp: mcp::Hub::new(store.clone(), knowledge_search.clone()),
            knowledge_search,
            store,
        }
    }
}

pub(crate) use commands::invoke_handler;

pub(crate) use mcp::relay_stdio;

#[cfg(test)]
mod ide_tests;
#[cfg(test)]
mod tests;
