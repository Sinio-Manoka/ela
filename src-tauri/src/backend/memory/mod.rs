mod graph;
pub(super) mod models;
mod retrieval;
mod semantic;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    store::Store,
};

pub(super) use graph::{Edge, Edit, Graph, Node, NodeKind};
pub(super) use semantic::{Answer, ModelSession, Search};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Settings {
    pub enabled: bool,
    pub global: bool,
    pub project: bool,
    pub model: models::ModelId,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            global: true,
            project: true,
            model: models::ModelId::default(),
        }
    }
}

impl Settings {
    pub fn allows(self, scope: Scope) -> bool {
        self.enabled
            && match scope {
                Scope::Global => self.global,
                Scope::Workspace { .. } => self.project,
            }
    }
}

pub(super) fn settings(store: &Store) -> Result<Settings> {
    store.read(|data| Ok(data.knowledge_settings))
}

pub(super) fn set_settings(store: &Store, settings: Settings) -> Result<Settings> {
    store.update(|data| {
        if settings.model != data.knowledge_settings.model && !settings.model.installed(store) {
            return Err(Error::Unavailable(
                "Install this embedding model before selecting it.".into(),
            ));
        }
        data.knowledge_settings = settings;
        Ok(settings)
    })
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Scope {
    Global,
    Workspace { workspace_id: Uuid },
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct MemoryState {
    global: Graph,
    workspaces: BTreeMap<Uuid, Graph>,
}

#[derive(Debug, Serialize)]
pub(super) struct Graphs {
    pub global: Graph,
    pub project: Option<ProjectGraph>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectGraph {
    pub workspace_id: Uuid,
    pub graph: Graph,
}

impl MemoryState {
    fn get(&self, scope: Scope) -> Option<&Graph> {
        match scope {
            Scope::Global => Some(&self.global),
            Scope::Workspace { workspace_id } => self.workspaces.get(&workspace_id),
        }
    }

    fn edit(&mut self, scope: Scope) -> &mut Graph {
        match scope {
            Scope::Global => &mut self.global,
            Scope::Workspace { workspace_id } => self.workspaces.entry(workspace_id).or_default(),
        }
    }
}

pub(super) fn view(store: &Store, workspace_id: Option<Uuid>) -> Result<Graphs> {
    store.read(|data| {
        let project = workspace_id
            .filter(|workspace_id| {
                data.knowledge_settings.allows(Scope::Workspace {
                    workspace_id: *workspace_id,
                })
            })
            .map(|workspace_id| {
                data.workspaces.get(workspace_id)?;
                let graph = data
                    .memories
                    .get(Scope::Workspace { workspace_id })
                    .cloned()
                    .unwrap_or_default();
                Ok::<_, Error>(ProjectGraph {
                    workspace_id,
                    graph,
                })
            })
            .transpose()?;
        Ok(Graphs {
            global: if data.knowledge_settings.allows(Scope::Global) {
                data.memories.global.clone()
            } else {
                Graph::default()
            },
            project,
        })
    })
}

pub(super) fn get(store: &Store, scope: Scope) -> Result<Graph> {
    store.read(|data| {
        authorize_scope(data, scope)?;
        Ok(data.memories.get(scope).cloned().unwrap_or_default())
    })
}

pub(super) fn search(store: &Store, scope: Scope, query: &str) -> Result<Graph> {
    if retrieval::terms(query).is_empty() {
        return Err(Error::InvalidInput("Enter a memory search term."));
    }
    store.read(|data| {
        authorize_scope(data, scope)?;
        Ok(data
            .memories
            .get(scope)
            .map(|graph| retrieval::select(graph, query, false))
            .unwrap_or_default())
    })
}

pub(super) fn apply(
    store: &Store,
    scope: Scope,
    edits: Vec<Edit>,
    expected_revision: u64,
) -> Result<Graph> {
    store.update(|data| {
        authorize_scope(data, scope)?;
        let graph = data.memories.edit(scope);
        graph.apply(edits, expected_revision)?;
        Ok(graph.clone())
    })
}

fn authorize_scope(data: &super::store::Data, scope: Scope) -> Result<()> {
    if !data.knowledge_settings.allows(scope) {
        return Err(Error::Unavailable(
            "This knowledge scope is disabled in Settings.".into(),
        ));
    }
    if let Scope::Workspace { workspace_id } = scope {
        data.workspaces.get(workspace_id)?;
    }
    Ok(())
}

#[derive(Serialize)]
pub(super) struct PromptGraphs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub global: Option<Graph>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<Graph>,
}

pub(super) fn prompt_graphs(
    store: &Store,
    workspace_id: Option<Uuid>,
    query: &str,
    include_global: bool,
    include_project: bool,
) -> Result<PromptGraphs> {
    store.read(|data| {
        let include_global = include_global && data.knowledge_settings.allows(Scope::Global);
        let include_project =
            include_project && data.knowledge_settings.enabled && data.knowledge_settings.project;
        if include_project && workspace_id.is_none() {
            return Err(Error::InvalidInput(
                "Project memory requires a selected workspace.",
            ));
        }
        if let Some(workspace_id) = workspace_id.filter(|_| include_project) {
            authorize_scope(data, Scope::Workspace { workspace_id })?;
        }
        let select = |scope| {
            data.memories
                .get(scope)
                .map(|graph| retrieval::for_prompt(graph, query))
                .filter(|graph| !graph.nodes.is_empty())
        };
        Ok(PromptGraphs {
            global: if include_global {
                select(Scope::Global)
            } else {
                None
            },
            project: if include_project {
                workspace_id.and_then(|workspace_id| select(Scope::Workspace { workspace_id }))
            } else {
                None
            },
        })
    })
}
