use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

use super::{
    error::{Error, Result},
    store::Store,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Workspace {
    pub id: Uuid,
    pub name: String,
    pub path: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkspaceState {
    active_workspace_id: Option<Uuid>,
    workspaces: Vec<Workspace>,
    #[serde(default)]
    archived: Vec<Workspace>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkspaceCatalog {
    pub active_workspace_id: Option<Uuid>,
    pub workspaces: Vec<Workspace>,
}

impl WorkspaceState {
    pub fn get(&self, id: Uuid) -> Result<&Workspace> {
        Ok(&self.workspaces[self.index_of(id)?])
    }

    fn index_of(&self, id: Uuid) -> Result<usize> {
        self.workspaces
            .iter()
            .position(|workspace| workspace.id == id)
            .ok_or(Error::NotFound("Workspace not found."))
    }
}

pub(super) fn list(store: &Store) -> Result<WorkspaceCatalog> {
    store.read(|data| {
        Ok(WorkspaceCatalog {
            active_workspace_id: data.workspaces.active_workspace_id,
            workspaces: data.workspaces.workspaces.clone(),
        })
    })
}

pub(super) fn open(store: &Store, path: &str) -> Result<Workspace> {
    if !Path::new(path).is_absolute() {
        return Err(Error::InvalidInput(
            "Select an absolute workspace folder path.",
        ));
    }
    let canonical = dunce::canonicalize(path)
        .map_err(|_| Error::InvalidInput("The workspace folder is unavailable."))?;
    ensure_folder(&canonical)?;
    let path = canonical
        .to_str()
        .ok_or(Error::InvalidInput("The workspace path must be Unicode."))?;
    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path);

    store.update(|data| {
        let state = &mut data.workspaces;
        let workspace = match state
            .workspaces
            .iter()
            .find(|workspace| workspace.path == path)
        {
            Some(workspace) => workspace.clone(),
            None => {
                let workspace = match state
                    .archived
                    .iter()
                    .position(|workspace| workspace.path == path)
                {
                    Some(index) => state.archived.remove(index),
                    None => Workspace {
                        id: Uuid::new_v4(),
                        name: name.to_owned(),
                        path: path.to_owned(),
                    },
                };
                state.workspaces.push(workspace.clone());
                workspace
            }
        };
        state.active_workspace_id = Some(workspace.id);
        Ok(workspace)
    })
}

pub(super) fn select(store: &Store, id: Option<Uuid>) -> Result<()> {
    store.update(|data| {
        if let Some(id) = id {
            let workspace = data.workspaces.get(id)?;
            ensure_folder(Path::new(&workspace.path))?;
        }
        data.workspaces.active_workspace_id = id;
        Ok(())
    })
}

pub(super) fn root(store: &Store, id: Uuid) -> Result<std::path::PathBuf> {
    with_root(store, id, |root| Ok(root.to_owned()))
}

pub(super) fn with_root<T>(
    store: &Store,
    id: Uuid,
    operation: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    store.read(|data| {
        let workspace = data.workspaces.get(id)?;
        let root = dunce::canonicalize(&workspace.path)
            .map_err(|_| Error::InvalidInput("The workspace folder is unavailable."))?;
        ensure_folder(&root)?;
        if root != Path::new(&workspace.path) {
            return Err(Error::Conflict(
                "The workspace folder now resolves to a different path.",
            ));
        }
        operation(&root)
    })
}

pub(super) fn rename(store: &Store, id: Uuid, name: &str) -> Result<Workspace> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::InvalidInput("Workspace name is required."));
    }
    store.update(|data| {
        let state = &mut data.workspaces;
        let index = state.index_of(id)?;
        let workspace = &mut state.workspaces[index];
        workspace.name = name.to_owned();
        Ok(workspace.clone())
    })
}

pub(super) fn archive(store: &Store, id: Uuid) -> Result<()> {
    store.update(|data| {
        let state = &mut data.workspaces;
        let index = state.index_of(id)?;
        let workspace = state.workspaces.remove(index);
        state.archived.push(workspace);
        if state.active_workspace_id == Some(id) {
            state.active_workspace_id = None;
        }
        Ok(())
    })
}

fn ensure_folder(path: &Path) -> Result<()> {
    if path.is_dir() {
        Ok(())
    } else {
        Err(Error::InvalidInput("The workspace folder is unavailable."))
    }
}
