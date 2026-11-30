use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};

use model2vec_rs::model::StaticModel;
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    Scope, get,
    graph::{Graph, Node},
};
use crate::backend::{
    error::{Error, Result},
    store::Store,
};

const TOKENIZER: &[u8] = include_bytes!("../../../resources/knowledge-model/tokenizer.json");
const WEIGHTS: &[u8] = include_bytes!("../../../resources/knowledge-model/model.safetensors");
const CONFIG: &[u8] = include_bytes!("../../../resources/knowledge-model/config.json");
pub(super) const MODEL_LICENSE: &str = include_str!("../../../resources/knowledge-model/LICENSE");
const MIN_SIMILARITY: f32 = 0.35;

#[derive(Clone, Default)]
pub(in crate::backend) struct Search {
    inner: Arc<Mutex<Index>>,
}

#[derive(Default)]
struct Index {
    model: Option<StaticModel>,
    scopes: VecDeque<ScopeIndex>,
}

struct ScopeIndex {
    scope: Scope,
    nodes: HashMap<Uuid, EmbeddedNode>,
}

struct EmbeddedNode {
    fingerprint: [u8; 32],
    passages: Vec<Passage>,
}

struct Passage {
    excerpt: String,
    vector: Vec<f32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Match {
    pub node_id: Uuid,
    pub title: String,
    pub excerpt: String,
    pub similarity: f32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Answer {
    pub revision: u64,
    pub matches: Vec<Match>,
    pub model: &'static str,
    pub license: &'static str,
}

impl Search {
    pub fn query(&self, store: &Store, scope: Scope, query: &str) -> Result<Answer> {
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 2_000 {
            return Err(Error::InvalidInput(
                "Enter a knowledge question of up to 2,000 characters.",
            ));
        }
        // Authorize and snapshot before loading the model; never hold the store lock during inference.
        let graph = get(store, scope)?;
        let mut index = self.inner.lock().map_err(|_| {
            Error::Unavailable("Local knowledge search is unavailable. Restart Ela.".into())
        })?;
        if index.model.is_none() {
            let started = std::time::Instant::now();
            index.model = Some(
                StaticModel::from_bytes(TOKENIZER, WEIGHTS, CONFIG, Some(true)).map_err(
                    |error| {
                        Error::Unavailable(format!(
                            "Could not load bundled knowledge embeddings: {error}"
                        ))
                    },
                )?,
            );
            tracing::info!(
                elapsed_ms = started.elapsed().as_millis(),
                "Loaded bundled knowledge embeddings"
            );
        }
        let Index { model, scopes } = &mut *index;
        let model = model.as_ref().ok_or_else(|| {
            Error::Unavailable("Knowledge embeddings were not initialized.".into())
        })?;
        if let Some(position) = scopes.iter().position(|cached| cached.scope == scope) {
            let cached = scopes.remove(position).ok_or_else(|| {
                Error::Unavailable("Knowledge index changed unexpectedly.".into())
            })?;
            scopes.push_front(cached);
        } else {
            scopes.push_front(ScopeIndex {
                scope,
                nodes: HashMap::new(),
            });
            scopes.truncate(3);
        }
        let cached = scopes
            .front_mut()
            .ok_or_else(|| Error::Unavailable("Knowledge index is unavailable.".into()))?;
        let current_ids: HashSet<_> = graph.nodes.iter().map(|node| node.id).collect();
        cached.nodes.retain(|id, _| current_ids.contains(id));
        for node in &graph.nodes {
            let fingerprint: [u8; 32] =
                Sha256::digest(format!("{}\0{}", node.title, node.content).as_bytes()).into();
            if cached
                .nodes
                .get(&node.id)
                .is_some_and(|entry| entry.fingerprint == fingerprint)
            {
                continue;
            }
            let excerpts = passages(node);
            let inputs: Vec<_> = excerpts
                .iter()
                .map(|excerpt| format!("{}\n{excerpt}", node.title))
                .collect();
            let vectors = model.encode(&inputs);
            if vectors.len() != excerpts.len() {
                return Err(Error::Runtime(
                    "The embedding model returned incomplete knowledge vectors.".into(),
                ));
            }
            cached.nodes.insert(
                node.id,
                EmbeddedNode {
                    fingerprint,
                    passages: excerpts
                        .into_iter()
                        .zip(vectors)
                        .map(|(excerpt, vector)| Passage { excerpt, vector })
                        .collect(),
                },
            );
        }
        let vector = model.encode(&[query.to_owned()]).pop().ok_or_else(|| {
            Error::Runtime("The embedding model returned no query vector.".into())
        })?;
        let matches = rank(&graph, &cached.nodes, query, &vector);
        Ok(Answer {
            revision: graph.revision,
            matches,
            model: "Potion-8M",
            license: MODEL_LICENSE,
        })
    }
}

fn passages(node: &Node) -> Vec<String> {
    let text = if node.content.trim().is_empty() {
        &node.title
    } else {
        &node.content
    };
    let boundaries: Vec<_> = text
        .char_indices()
        .map(|(index, _)| index)
        .chain(std::iter::once(text.len()))
        .collect();
    let length = boundaries.len() - 1;
    let mut start = 0;
    let mut passages = Vec::new();
    while start < length {
        let mut end = (start + 1_100).min(length);
        if end < length {
            if let Some(boundary) = (end.saturating_sub(150).max(start + 1)..end)
                .rev()
                .find(|&index| text[boundaries[index]..].starts_with(char::is_whitespace))
            {
                end = boundary;
            }
        }
        let excerpt = text[boundaries[start]..boundaries[end]].trim();
        if !excerpt.is_empty() {
            passages.push(excerpt.to_owned());
        }
        if end == length {
            break;
        }
        start = end.saturating_sub(140).max(start + 1);
    }
    passages
}

fn rank(
    graph: &Graph,
    index: &HashMap<Uuid, EmbeddedNode>,
    query: &str,
    vector: &[f32],
) -> Vec<Match> {
    let query = query.to_lowercase();
    let mut matches: Vec<_> = graph
        .nodes
        .iter()
        .filter_map(|node| {
            let exact_title = node.title.to_lowercase().contains(&query);
            let (passage, similarity) = index
                .get(&node.id)?
                .passages
                .iter()
                .map(|passage| (passage, dot(&passage.vector, vector)))
                .max_by(|a, b| a.1.total_cmp(&b.1))?;
            (exact_title || similarity >= MIN_SIMILARITY).then(|| {
                (
                    exact_title,
                    Match {
                        node_id: node.id,
                        title: node.title.clone(),
                        excerpt: passage.excerpt.clone(),
                        similarity,
                    },
                )
            })
        })
        .collect();
    matches.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.similarity.total_cmp(&a.1.similarity))
            .then_with(|| a.1.node_id.cmp(&b.1.node_id))
    });
    matches
        .into_iter()
        .take(4)
        .map(|(_, result)| result)
        .collect()
}

fn dot(left: &[f32], right: &[f32]) -> f32 {
    left.iter().zip(right).map(|(a, b)| a * b).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        memory::{Edit, graph::NodeKind},
        tests::TestDirectory,
        workspaces,
    };

    fn node(title: &str, content: &str) -> Node {
        Node {
            id: Uuid::new_v4(),
            kind: NodeKind::Fact,
            title: title.into(),
            content: content.into(),
        }
    }

    #[test]
    fn embedded_queries_find_paraphrases_and_invalidate_edited_and_deleted_nodes() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let search = Search::default();
        let mut credential = node(
            "Credentials",
            "Provider API keys are stored in the operating system keychain, never in plaintext settings or databases.",
        );
        let other = node(
            "Canvas",
            "The graph uses rectangular nodes, curved arrows and a dotted background.",
        );
        super::super::apply(
            &store,
            Scope::Global,
            vec![
                Edit::UpsertNode {
                    node: credential.clone(),
                },
                Edit::UpsertNode { node: other },
            ],
            0,
        )
        .unwrap();
        let started = std::time::Instant::now();
        let answer = search
            .query(
                &store,
                Scope::Global,
                "Where do we keep authentication secrets?",
            )
            .unwrap();
        eprintln!(
            "Cold embedded search: {:?}, matches: {:?}",
            started.elapsed(),
            answer.matches
        );
        assert_eq!(
            answer.matches.first().map(|hit| hit.node_id),
            Some(credential.id)
        );
        let started = std::time::Instant::now();
        let warm = search
            .query(
                &store,
                Scope::Global,
                "Where do we keep authentication secrets?",
            )
            .unwrap();
        eprintln!("Warm embedded search: {:?}", started.elapsed());
        assert_eq!(warm.matches[0].excerpt, credential.content);

        credential.content = "Layout controls let you zoom and move graph cards.".into();
        super::super::apply(
            &store,
            Scope::Global,
            vec![Edit::UpsertNode {
                node: credential.clone(),
            }],
            1,
        )
        .unwrap();
        let edited = search.query(&store, Scope::Global, "Credentials").unwrap();
        assert_eq!(edited.revision, 2);
        assert_eq!(edited.matches[0].excerpt, credential.content);
        super::super::apply(
            &store,
            Scope::Global,
            vec![Edit::RemoveNode { id: credential.id }],
            2,
        )
        .unwrap();
        let removed = search.query(&store, Scope::Global, "Credentials").unwrap();
        assert!(
            removed
                .matches
                .iter()
                .all(|hit| hit.node_id != credential.id)
        );
        assert!(
            search
                .query(
                    &store,
                    Scope::Global,
                    "How do whales migrate across the Pacific ocean?"
                )
                .unwrap()
                .matches
                .is_empty()
        );
        assert!(search.query(&store, Scope::Global, "").is_err());
    }

    #[test]
    fn queries_isolate_graphs_even_when_ids_and_revisions_match() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let search = Search::default();
        let workspace = workspaces::open(&store, &temp.workspace("project")).unwrap();
        let project = Scope::Workspace {
            workspace_id: workspace.id,
        };
        let global_node = node("Storage", "Personal notes stay on the local disk.");
        let project_node = Node {
            content: "Project records use an encrypted SQLite database.".into(),
            ..global_node.clone()
        };
        super::super::apply(
            &store,
            Scope::Global,
            vec![Edit::UpsertNode {
                node: global_node.clone(),
            }],
            0,
        )
        .unwrap();
        super::super::apply(
            &store,
            project,
            vec![Edit::UpsertNode {
                node: project_node.clone(),
            }],
            0,
        )
        .unwrap();
        for scope in [Scope::Global, project, Scope::Global] {
            let answer = search.query(&store, scope, "Storage").unwrap();
            let expected = if scope == project {
                &project_node.content
            } else {
                &global_node.content
            };
            assert_eq!(&answer.matches[0].excerpt, expected);
        }
        assert!(
            search
                .query(
                    &store,
                    Scope::Workspace {
                        workspace_id: Uuid::new_v4()
                    },
                    "Storage"
                )
                .is_err()
        );
    }

    #[test]
    fn long_unicode_notes_keep_their_tail_searchable() {
        let content = format!(
            "{}End of note: passwords live in the operating system keychain.",
            "Architecture \u{1f4dd} consists of related modules.\n".repeat(90)
        );
        let note = node("Architecture", &content);
        let chunks = passages(&note);
        assert!(chunks.len() > 1);
        assert!(chunks.last().unwrap().ends_with("system keychain."));
        assert!(
            chunks
                .iter()
                .all(|chunk| content.contains(chunk) && chunk.chars().count() <= 1_100)
        );
    }
}
