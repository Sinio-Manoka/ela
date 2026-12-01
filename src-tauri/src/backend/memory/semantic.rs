use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex, Weak},
};

use model2vec_rs::model::StaticModel;
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    Scope, get,
    graph::{Graph, Node},
    models::ModelId,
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
    model: Option<(ModelId, Weak<StaticModel>)>,
    scopes: VecDeque<ScopeIndex>,
}

pub(in crate::backend) struct ModelSession {
    state: Mutex<ModelSessionState>,
}

enum ModelSessionState {
    Open { model: Option<Arc<StaticModel>> },
    Closed,
}

impl Default for ModelSession {
    fn default() -> Self {
        Self {
            state: Mutex::new(ModelSessionState::Open { model: None }),
        }
    }
}

impl ModelSession {
    pub fn close(&self) {
        *self.state.lock().unwrap() = ModelSessionState::Closed;
    }

    fn hold(&self, selected: &Arc<StaticModel>) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        let ModelSessionState::Open { model } = &mut *state else {
            return Err(Error::Conflict("This knowledge search session has ended."));
        };
        *model = Some(Arc::clone(selected));
        Ok(())
    }
}

struct ScopeIndex {
    scope: Scope,
    nodes: HashMap<Uuid, EmbeddedNode>,
}

struct EmbeddedNode {
    fingerprint: [u8; 32],
    terms: HashSet<String>,
    passages: Vec<Passage>,
}

struct Passage {
    excerpt: String,
    vector: Vec<f32>,
    terms: HashSet<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct Match {
    pub node_id: Uuid,
    pub title: String,
    pub excerpt: String,
    pub similarity: f32,
    #[serde(skip)]
    pub relevance: f32,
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
    pub fn clear(&self) {
        if let Ok(mut index) = self.inner.lock() {
            index.scopes.clear();
        }
    }

    pub fn query(&self, store: &Store, scope: Scope, query: &str) -> Result<Answer> {
        self.query_in_session(&ModelSession::default(), store, scope, query)
    }

    pub fn query_in_session(
        &self,
        session: &ModelSession,
        store: &Store,
        scope: Scope,
        query: &str,
    ) -> Result<Answer> {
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
        let settings = super::settings(store)?;
        if !settings.allows(scope) {
            return Err(Error::Unavailable(
                "This knowledge scope is disabled in Settings.".into(),
            ));
        }
        let selected = settings.model;
        if index.model.as_ref().is_some_and(|(id, _)| *id != selected) {
            *index = Index::default();
        }
        let model = if let Some(model) = index.model.as_ref().and_then(|(_, model)| model.upgrade())
        {
            model
        } else {
            let started = std::time::Instant::now();
            if !selected.installed(store) {
                return Err(Error::Unavailable(
                    "Install the selected knowledge embedding model in Settings.".into(),
                ));
            }
            let loaded = if selected == ModelId::Base8m {
                StaticModel::from_bytes(TOKENIZER, WEIGHTS, CONFIG, Some(true))
            } else {
                StaticModel::from_pretrained(
                    selected.local_directory(store),
                    None,
                    Some(true),
                    None,
                )
            };
            let model = loaded.map_err(|_| {
                Error::Unavailable("Could not load the selected knowledge embedding model.".into())
            })?;
            let model = Arc::new(model);
            index.model = Some((selected, Arc::downgrade(&model)));
            tracing::info!(
                elapsed_ms = started.elapsed().as_millis(),
                model = selected.name(),
                "Loaded local knowledge embeddings"
            );
            model
        };
        session.hold(&model)?;
        let scopes = &mut index.scopes;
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
                    terms: keywords(&node.title),
                    passages: excerpts
                        .into_iter()
                        .zip(vectors)
                        .map(|(excerpt, vector)| Passage {
                            terms: keywords(&excerpt),
                            excerpt,
                            vector,
                        })
                        .collect(),
                },
            );
        }
        let vector = model.encode(&[query.to_owned()]).pop().ok_or_else(|| {
            Error::Runtime("The embedding model returned no query vector.".into())
        })?;
        let matches = rank(&graph, &cached.nodes, query, &vector);
        if !super::settings(store)?.allows(scope) {
            return Err(Error::Unavailable(
                "This knowledge scope is disabled in Settings.".into(),
            ));
        }
        Ok(Answer {
            revision: graph.revision,
            matches,
            model: selected.name(),
            license: MODEL_LICENSE,
        })
    }

    #[cfg(test)]
    pub fn has_loaded_model(&self) -> bool {
        self.inner
            .lock()
            .unwrap()
            .model
            .as_ref()
            .is_some_and(|(_, model)| model.strong_count() > 0)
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
    let terms = query_keywords(&query);
    let mut matches: Vec<_> = graph
        .nodes
        .iter()
        .filter_map(|node| {
            let exact_title = node.title.to_lowercase().contains(&query);
            let indexed = index.get(&node.id)?;
            let title_hits = terms.intersection(&indexed.terms).count();
            let (passage, similarity, relevance) = indexed
                .passages
                .iter()
                .filter_map(|passage| {
                    let hits = terms.intersection(&passage.terms).count();
                    let lexical = (2 * title_hits + hits) as f32 / (3 * terms.len().max(1)) as f32;
                    let all_terms_match = !terms.is_empty()
                        && terms.iter().all(|term| {
                            indexed.terms.contains(term) || passage.terms.contains(term)
                        });
                    let similarity = dot(&passage.vector, vector);
                    let relevance = similarity
                        + 0.35 * lexical
                        + if all_terms_match { 0.35 } else { 0.0 }
                        + if exact_title { 1.0 } else { 0.0 };
                    (exact_title
                        || similarity >= MIN_SIMILARITY
                        || lexical >= 0.45
                        || all_terms_match)
                        .then_some((passage, similarity, relevance))
                })
                .max_by(|a, b| a.2.total_cmp(&b.2))?;
            Some(Match {
                node_id: node.id,
                title: node.title.clone(),
                excerpt: passage.excerpt.clone(),
                similarity,
                relevance,
            })
        })
        .collect();
    matches.sort_by(|a, b| {
        b.relevance
            .total_cmp(&a.relevance)
            .then_with(|| a.node_id.cmp(&b.node_id))
    });
    matches.into_iter().take(4).collect()
}

fn query_keywords(query: &str) -> HashSet<String> {
    let mut parts = query.splitn(3, ' ');
    if let (Some("what" | "which"), Some(answer_type), Some(rest)) =
        (parts.next(), parts.next(), parts.next())
    {
        let (answer_type, rest) = if answer_type == "programming" {
            rest.split_once(' ').unwrap_or((answer_type, rest))
        } else {
            (answer_type, rest)
        };
        // In a question like "what language do we use for the backend?", the
        // topic can be in the note even when the requested answer type isn't.
        if matches!(
            answer_type,
            "language" | "framework" | "library" | "database" | "runtime" | "tool"
        ) && let Some((_, topic)) = rest.rsplit_once(" for ")
        {
            let terms = keywords(topic);
            if !terms.is_empty() {
                return terms;
            }
        }
    }
    keywords(query)
}

fn keywords(text: &str) -> HashSet<String> {
    super::retrieval::terms(text)
        .into_iter()
        .filter(|term| {
            term.chars().count() > 2
                && !matches!(
                    term.as_str(),
                    "what"
                        | "when"
                        | "where"
                        | "which"
                        | "does"
                        | "the"
                        | "are"
                        | "was"
                        | "with"
                        | "and"
                        | "how"
                        | "about"
                        | "have"
                        | "our"
                        | "this"
                        | "that"
                        | "did"
                        | "for"
                        | "can"
                        | "using"
                        | "use"
                )
        })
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
    fn body_terms_find_tech_stack_even_below_the_embedding_cutoff() {
        let frontend = "**Frontend:** React 19, Tailwind CSS, and shadcn.";
        let backend = "**Rust Backend:** Tokio, Serde, tracing, and reqwest.";
        let tooling = "**External Runtime Dependencies:** language servers include rust-analyzer.";
        let stack = node("Tech Stack", &format!("{frontend}\n\n{backend}"));
        let tools = node("Development Tools", tooling);
        let indexed = |note: &Node, excerpts: &[(&str, f32)]| EmbeddedNode {
            fingerprint: [0; 32],
            terms: keywords(&note.title),
            passages: excerpts
                .iter()
                .map(|&(excerpt, similarity)| Passage {
                    excerpt: excerpt.into(),
                    terms: keywords(excerpt),
                    vector: vec![similarity],
                })
                .collect(),
        };
        let index = HashMap::from([
            (
                stack.id,
                indexed(&stack, &[(frontend, 0.1), (backend, 0.05)]),
            ),
            (tools.id, indexed(&tools, &[(tooling, 0.33)])),
        ]);
        let graph = Graph {
            nodes: vec![stack, tools],
            ..Default::default()
        };
        for (question, expected) in [
            ("What are we using for the Frontend?", frontend),
            ("what language are we using for the backend?", backend),
            (
                "Which programming language do we use for the backend?",
                backend,
            ),
        ] {
            let matches = rank(&graph, &index, question, &[1.0]);
            assert_eq!(matches.len(), 1, "{question}");
            assert_eq!(matches[0].excerpt, expected);
        }
        assert!(
            rank(
                &graph,
                &index,
                "What database do we use for deployment?",
                &[1.0],
            )
            .is_empty()
        );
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
        assert!(!search.has_loaded_model());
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
        assert!(!search.has_loaded_model());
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
