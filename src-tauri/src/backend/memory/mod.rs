mod graph;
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

#[cfg(test)]
pub(super) use graph::{Edge, Node, NodeKind};
pub(super) use graph::{Edit, Graph};
pub(super) use semantic::{Answer, Search};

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
            global: data.memories.global.clone(),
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
