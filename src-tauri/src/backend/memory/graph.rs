use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::backend::error::{Error, Result};

#[derive(Clone, Debug, Default, Serialize)]
pub(in crate::backend) struct Graph {
    pub revision: u64,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) enum NodeKind {
    Note,
    Preference,
    Fact,
    Decision,
    Convention,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(in crate::backend) struct Node {
    pub id: Uuid,
    pub kind: NodeKind,
    pub title: String,
    pub content: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(in crate::backend) struct Edge {
    pub id: Uuid,
    pub source: Uuid,
    pub target: Uuid,
    pub relation: String,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(in crate::backend) enum Edit {
    UpsertNode { node: Node },
    RemoveNode { id: Uuid },
    UpsertEdge { edge: Edge },
    RemoveEdge { id: Uuid },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredGraph {
    Graph {
        revision: u64,
        nodes: Vec<Node>,
        edges: Vec<Edge>,
    },
    LegacyText {
        revision: u64,
        markdown: String,
    },
}

impl<'de> Deserialize<'de> for Graph {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        Ok(match StoredGraph::deserialize(deserializer)? {
            StoredGraph::Graph {
                revision,
                nodes,
                edges,
            } => Self {
                revision,
                nodes,
                edges,
            },
            StoredGraph::LegacyText { revision, markdown } => {
                let nodes = if markdown.is_empty() {
                    Vec::new()
                } else {
                    vec![Node {
                        // Node IDs are scoped to a graph. The stable ID keeps repeated migration reads identical.
                        id: Uuid::from_u128(1),
                        kind: NodeKind::Note,
                        title: "Imported memory".into(),
                        content: markdown,
                    }]
                };
                Self {
                    revision,
                    nodes,
                    edges: Vec::new(),
                }
            }
        })
    }
}

impl Graph {
    pub fn apply(&mut self, edits: Vec<Edit>, expected_revision: u64) -> Result<()> {
        if self.revision != expected_revision {
            return Err(Error::Conflict(
                "The memory graph changed since it was loaded.",
            ));
        }
        if edits.is_empty() {
            return Err(Error::InvalidInput("Provide at least one graph edit."));
        }
        let mut nodes = Indexed::new(self.nodes.clone(), |node| node.id);
        let mut edges = Indexed::new(self.edges.clone(), |edge| edge.id);

        for edit in edits {
            match edit {
                Edit::UpsertNode { mut node } => {
                    node.title = node.title.trim().to_owned();
                    if node.id.is_nil() || node.title.is_empty() || node.title.chars().count() > 160
                    {
                        return Err(Error::InvalidInput(
                            "A memory node needs an ID and a title of up to 160 characters.",
                        ));
                    }
                    nodes.upsert(node.id, node);
                }
                Edit::RemoveNode { id } => {
                    if !nodes.remove(id) {
                        return Err(Error::NotFound("Memory node not found."));
                    }
                    edges.delete_matching(|edge| edge.source == id || edge.target == id);
                }
                Edit::UpsertEdge { mut edge } => {
                    edge.relation = edge.relation.trim().to_owned();
                    if edge.id.is_nil()
                        || edge.relation.is_empty()
                        || edge.relation.chars().count() > 80
                    {
                        return Err(Error::InvalidInput(
                            "A relationship needs an ID and a label of up to 80 characters.",
                        ));
                    }
                    edges.upsert(edge.id, edge);
                }
                Edit::RemoveEdge { id } => {
                    if !edges.remove(id) {
                        return Err(Error::NotFound("Memory relationship not found."));
                    }
                }
            }
        }

        let mut relationships = HashSet::new();
        for edge in edges.items.iter().flatten() {
            if edge.source == edge.target
                || !nodes.contains(edge.source)
                || !nodes.contains(edge.target)
            {
                return Err(Error::InvalidInput(
                    "A relationship must connect two distinct nodes in the same graph.",
                ));
            }
            if !relationships.insert((edge.source, edge.target, edge.relation.as_str())) {
                return Err(Error::Conflict("This relationship already exists."));
            }
        }
        self.revision = self.revision.checked_add(1).ok_or(Error::Conflict(
            "The memory graph revision cannot be advanced.",
        ))?;
        self.nodes = nodes.items.into_iter().flatten().collect();
        self.edges = edges.items.into_iter().flatten().collect();
        Ok(())
    }
}

// Keep graph display order while resolving edits by ID.
struct Indexed<T> {
    positions: HashMap<Uuid, usize>,
    items: Vec<Option<T>>,
}

impl<T> Indexed<T> {
    fn new(items: Vec<T>, id: impl Fn(&T) -> Uuid) -> Self {
        let positions = items
            .iter()
            .enumerate()
            .map(|(index, item)| (id(item), index))
            .collect();
        Self {
            positions,
            items: items.into_iter().map(Some).collect(),
        }
    }

    fn contains(&self, id: Uuid) -> bool {
        self.positions.contains_key(&id)
    }

    fn upsert(&mut self, id: Uuid, item: T) {
        if let Some(&index) = self.positions.get(&id) {
            self.items[index] = Some(item);
        } else {
            self.positions.insert(id, self.items.len());
            self.items.push(Some(item));
        }
    }

    fn remove(&mut self, id: Uuid) -> bool {
        if let Some(index) = self.positions.remove(&id) {
            self.items[index] = None;
            true
        } else {
            false
        }
    }

    fn delete_matching(&mut self, predicate: impl Fn(&T) -> bool) {
        self.positions.retain(|_, index| {
            if self.items[*index].as_ref().is_some_and(&predicate) {
                self.items[*index] = None;
                false
            } else {
                true
            }
        });
    }
}
