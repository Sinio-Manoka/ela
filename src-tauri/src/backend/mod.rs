mod agents;
mod checkpoints;
mod commands;
mod credentials;
mod error;
mod files;
mod git;
mod language;
mod memory;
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

use tauri::Manager;

use self::{providers::ProviderService, store::Store};

#[derive(Clone)]
struct Backend {
    store: Store,
    providers: ProviderService,
    agents: agents::Agents,
    language: language::LanguageServers,
    terminals: terminal::Terminals,
    watches: watch::Watches,
}

pub(crate) fn install(app: &mut tauri::App) -> tauri::Result<()> {
    let directory = app.path().app_local_data_dir()?;
    app.manage(Backend::new(directory));
    Ok(())
}

impl Backend {
    fn new(directory: PathBuf) -> Self {
        let store = Store::new(directory);
        Self {
            providers: ProviderService::new(store.clone()),
            agents: agents::Agents::default(),
            language: language::LanguageServers::default(),
            terminals: terminal::Terminals::default(),
            watches: watch::Watches::default(),
            store,
        }
    }
}

pub(crate) use commands::invoke_handler;

#[cfg(test)]
mod ide_tests;
#[cfg(test)]
mod tests;
