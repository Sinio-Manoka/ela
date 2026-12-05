use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock, mpsc},
    time::{Duration, Instant, SystemTime},
};

use ignore::WalkBuilder;
use notify::{Event, EventKind, RecursiveMode, Watcher, event::ModifyKind};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tree_sitter_tags::{TagsConfiguration, TagsContext};

use super::{
    error::{Error, Result},
    files, memory,
    store::Store,
    workspaces,
};
use uuid::Uuid;

const MAX_SOURCE_BYTES: u64 = 1024 * 1024;
const MAX_FILES_PER_QUERY: usize = 24;
const AGENT_FILES_PER_QUERY: usize = 6;
const MAX_EXCERPT_LINES: usize = 120;
const MAX_EXCERPT_BYTES: usize = 12 * 1024;
const FILE_PAGE_SIZE: usize = 40;
const RELATIONSHIP_PAGE_SIZE: usize = 24;

#[derive(Clone)]
pub(super) struct CodeGraphs {
    slots: Arc<Mutex<HashMap<PathBuf, Slot>>>,
    cache: PathBuf,
}

struct Slot {
    graph: Arc<RwLock<Graph>>,
    touched: Instant,
}

#[derive(Default)]
struct Graph {
    status: Status,
    files: BTreeMap<String, IndexedFile>,
    locations: HashMap<String, SymbolFiles>,
    dependencies: Vec<Edge>,
}

#[derive(Default)]
struct SymbolFiles {
    definitions: Vec<Arc<str>>,
    references: Vec<Arc<str>>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    building: bool,
    watching: bool,
    progress: Option<u8>,
    file_count: usize,
    revision: u64,
    partial: bool,
}

#[derive(Deserialize, Serialize)]
struct IndexedFile {
    stamp: Option<(SystemTime, u64)>,
    symbols: Vec<Symbol>,
    imports: Vec<imports::Import>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Symbol {
    name: String,
    kind: String,
    line: usize,
    #[serde(rename = "endLine", skip_serializing_if = "Option::is_none")]
    end_line: Option<usize>,
    definition: bool,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub query: Option<String>,
    pub path: Option<String>,
    pub start_line: Option<usize>,
    pub end_line: Option<usize>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub relationship_offset: usize,
    pub include_source: Option<bool>,
    #[serde(default)]
    pub include_relationships: bool,
    pub relationship_kind: Option<RelationshipKind>,
    pub relationship_symbol: Option<String>,
    pub relationship_limit: Option<usize>,
    pub symbol: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum RelationshipKind {
    Imports,
    Dependents,
    References,
}

impl Request {
    fn wants_source(&self) -> bool {
        self.include_source.unwrap_or(
            self.start_line.is_some() || self.end_line.is_some() || self.symbol.is_some(),
        )
    }

    fn has_relationship_filters(&self) -> bool {
        self.relationship_kind.is_some()
            || self.relationship_symbol.is_some()
            || self.relationship_limit.is_some()
    }

    fn wants_relationships(&self) -> bool {
        self.include_relationships
            || self.relationship_offset != 0
            || self.has_relationship_filters()
    }

    fn selected_relationship_kind(&self) -> Option<RelationshipKind> {
        self.relationship_kind.or(self
            .relationship_symbol
            .as_ref()
            .map(|_| RelationshipKind::References))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Search {
    status: Status,
    files: Vec<FileMatch>,
    edges: Vec<Edge>,
    excerpt: Option<Excerpt>,
    matched_count: usize,
    next_offset: Option<usize>,
    relationships: Option<Relationships>,
}

#[derive(Serialize)]
struct FileMatch {
    path: String,
    symbols: Vec<Symbol>,
}

#[derive(Clone, Serialize)]
struct Edge {
    source: String,
    target: String,
    symbol: String,
    kind: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Overview {
    paths: Vec<String>,
    total: usize,
    next_offset: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Relationships {
    edges: Vec<Edge>,
    total: usize,
    next_offset: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Excerpt {
    path: String,
    start_line: usize,
    end_line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    next_start_line: Option<usize>,
    text: String,
}

pub(super) fn allowed_root(store: &Store, id: Uuid) -> Result<PathBuf> {
    let settings = memory::settings(store)?;
    if !settings.enabled || !settings.project {
        return Err(Error::Unavailable("Project knowledge is disabled.".into()));
    }
    workspaces::root(store, id)
}

impl CodeGraphs {
    pub fn new(data_directory: &Path) -> Self {
        Self {
            slots: Arc::default(),
            cache: data_directory.join("code-graphs-v3"),
        }
    }

    pub fn warm(&self, root: &Path) {
        self.graph(root);
    }

    pub fn status(&self, root: &Path) -> Status {
        self.graph(root).read().unwrap().status.clone()
    }

    pub fn overview(&self, root: &Path, query: &str, offset: usize) -> Result<Overview> {
        if query.chars().count() > 200 {
            return Err(Error::InvalidInput("Search with at most 200 characters."));
        }
        let query = query.trim().replace('\\', "/").to_lowercase();
        let graph = self.graph(root);
        let graph = graph.read().unwrap();
        let terms: Vec<_> = query.split_whitespace().collect();
        if terms.is_empty() {
            let total = graph.files.len();
            return Ok(Overview {
                paths: graph
                    .files
                    .keys()
                    .skip(offset)
                    .take(FILE_PAGE_SIZE)
                    .cloned()
                    .collect(),
                total,
                next_offset: next_offset(offset, FILE_PAGE_SIZE, total),
            });
        }
        let matches = graph.ranked_paths(&query, &terms, true);
        let total = matches.len();
        let paths = matches
            .into_iter()
            .skip(offset)
            .take(FILE_PAGE_SIZE)
            .map(|(_, path)| path.to_owned())
            .collect();
        Ok(Overview {
            paths,
            total,
            next_offset: next_offset(offset, FILE_PAGE_SIZE, total),
        })
    }

    pub fn forget(&self, root: &Path) {
        self.slots.lock().unwrap().remove(root);
    }

    pub fn clear(&self) {
        self.slots.lock().unwrap().clear();
    }

    fn graph(&self, root: &Path) -> Arc<RwLock<Graph>> {
        let mut slots = self.slots.lock().unwrap();
        if !slots.contains_key(root)
            && slots.len() >= 4
            && let Some(oldest) = slots
                .iter()
                .min_by_key(|(_, slot)| slot.touched)
                .map(|(path, _)| path.clone())
        {
            slots.remove(&oldest);
        }
        let slot = slots.entry(root.to_owned()).or_insert_with(|| {
            let graph = Arc::new(RwLock::new(Graph {
                status: Status {
                    building: true,
                    ..Status::default()
                },
                ..Graph::default()
            }));
            let worker = Arc::downgrade(&graph);
            let root = root.to_owned();
            let key = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
            let cache = self.cache.join(format!("{key}.json"));
            std::thread::spawn(move || build_and_watch(&root, &cache, worker));
            Slot {
                graph,
                touched: Instant::now(),
            }
        });
        slot.touched = Instant::now();
        slot.graph.clone()
    }

    pub fn search(&self, root: &Path, request: Request, for_agent: bool) -> Result<Search> {
        let query = request
            .query
            .as_deref()
            .unwrap_or("")
            .trim()
            .replace('\\', "/")
            .to_lowercase();
        if query.chars().count() > 200 {
            return Err(Error::InvalidInput("Search with at most 200 characters."));
        }
        let exact = request.path.as_deref().map(|path| path.replace('\\', "/"));
        if exact.is_none()
            && (request.has_relationship_filters() || request.relationship_offset != 0)
        {
            return Err(Error::InvalidInput(
                "Specify a file path when filtering or paging relationships.",
            ));
        }
        if request
            .relationship_limit
            .is_some_and(|limit| !(1..=RELATIONSHIP_PAGE_SIZE).contains(&limit))
        {
            return Err(Error::InvalidInput(
                "Choose a relationship limit from 1 through 24.",
            ));
        }
        if let Some(symbol) = request.relationship_symbol.as_deref()
            && (symbol.trim().is_empty()
                || symbol.chars().count() > 200
                || request.selected_relationship_kind() != Some(RelationshipKind::References))
        {
            return Err(Error::InvalidInput(
                "Use a symbol name of up to 200 characters to filter references.",
            ));
        }
        if let Some(path) = exact.as_deref()
            && !files::safe_reference(files::relative(path)?)
        {
            return Err(Error::InvalidInput(
                "This file cannot be used as code context.",
            ));
        }
        let graph = self.graph(root);
        if request.symbol.is_some()
            && (exact.is_none() || request.start_line.is_some() || request.end_line.is_some())
        {
            return Err(Error::InvalidInput(
                "Use a path and symbol together, or a path and line range.",
            ));
        }
        let mut result = {
            let graph = graph.read().unwrap();
            if !for_agent || exact.is_none() && request.include_relationships {
                graph.search(
                    &query,
                    exact.as_deref(),
                    request.offset,
                    request.relationship_offset,
                    !for_agent,
                )
            } else {
                graph.compact_search(&query, exact.as_deref(), &request)
            }
        };
        if for_agent
            && request.wants_source()
            && let Some(path) = exact.as_deref()
        {
            if !result.files.iter().any(|entry| entry.path == path) {
                return Err(Error::Unavailable(
                    if result.status.building {
                        "The code graph is still building."
                    } else {
                        "The file is outside the indexed source set."
                    }
                    .into(),
                ));
            }
            let (start, end) = if let Some(name) = request.symbol.as_deref() {
                let mut definitions = result.files[0]
                    .symbols
                    .iter()
                    .filter(|symbol| symbol.definition && symbol.name == name);
                let symbol = definitions.next().ok_or(Error::NotFound(
                    "No matching symbol definition was indexed in this file.",
                ))?;
                if definitions.next().is_some() {
                    return Err(Error::Conflict(
                        "This file defines that name more than once. Use the line range from the outline.",
                    ));
                }
                (
                    Some(symbol.line),
                    Some(symbol.end_line.unwrap_or(symbol.line)),
                )
            } else {
                (request.start_line, request.end_line)
            };
            result.excerpt = Some(read_excerpt(root, path, start, end)?);
        }
        Ok(result)
    }
}

impl Graph {
    fn relationships(
        &self,
        path: &str,
        offset: usize,
        limit: usize,
        kind: Option<RelationshipKind>,
        symbol: Option<&str>,
    ) -> Relationships {
        let mut total = 0;
        let mut edges = Vec::new();
        let mut add_edge = |source: &str, target: &str, symbol: &str, kind| {
            if total >= offset && edges.len() < limit {
                edges.push(Edge {
                    source: source.into(),
                    target: target.into(),
                    symbol: symbol.into(),
                    kind,
                });
            }
            total += 1;
        };
        if kind == Some(RelationshipKind::References) {
            let mut seen = HashSet::new();
            if let Some(file) = self.files.get(path) {
                for tag in &file.symbols {
                    if symbol.is_some_and(|symbol| symbol != tag.name)
                        || !seen.insert((tag.name.as_str(), tag.definition))
                    {
                        continue;
                    }
                    let Some(locations) = self.locations.get(&tag.name) else {
                        continue;
                    };
                    let related = if tag.definition {
                        &locations.references
                    } else {
                        &locations.definitions
                    };
                    for other in related
                        .iter()
                        .map(AsRef::<str>::as_ref)
                        .filter(|other| *other != path)
                    {
                        let (source, target) = if tag.definition {
                            (other, path)
                        } else {
                            (path, other)
                        };
                        add_edge(source, target, &tag.name, "reference");
                    }
                }
            }
        } else {
            for edge in self.dependencies.iter().filter(|edge| match kind {
                Some(RelationshipKind::Imports) => edge.source == path,
                Some(RelationshipKind::Dependents) => edge.target == path,
                _ => edge.source == path || edge.target == path,
            }) {
                add_edge(&edge.source, &edge.target, &edge.symbol, edge.kind);
            }
        }
        Relationships {
            edges,
            total,
            next_offset: next_offset(offset, limit, total),
        }
    }

    fn compact_search(&self, query: &str, exact: Option<&str>, request: &Request) -> Search {
        let terms: Vec<_> = query.split_whitespace().collect();
        let ranked = if let Some(path) = exact {
            self.files
                .get_key_value(path)
                .map(|(path, _)| (0, path.as_str()))
                .into_iter()
                .collect()
        } else {
            self.ranked_paths(query, &terms, false)
        };
        let matched_count = ranked.len();
        let offset = if exact.is_some() { 0 } else { request.offset };
        let files = ranked
            .into_iter()
            .skip(offset)
            .take(AGENT_FILES_PER_QUERY)
            .map(|(_, path)| {
                let tags = &self.files[path].symbols;
                let matches = |tag: &Symbol| {
                    terms
                        .iter()
                        .any(|term| tag.name.to_lowercase().contains(term))
                };
                let symbols = if let Some(name) = request.symbol.as_deref() {
                    tags.iter()
                        .filter(|tag| tag.definition && tag.name == name)
                        .take(2)
                        .cloned()
                        .collect()
                } else if exact.is_some() && terms.is_empty() {
                    if request.wants_source() || request.wants_relationships() {
                        Vec::new()
                    } else {
                        tags.iter()
                            .filter(|tag| tag.definition)
                            .take(24)
                            .cloned()
                            .collect()
                    }
                } else {
                    let limit = if exact.is_some() { 16 } else { 3 };
                    tags.iter()
                        .filter(|tag| tag.definition && matches(tag))
                        .chain(tags.iter().filter(|tag| !tag.definition && matches(tag)))
                        .take(limit)
                        .cloned()
                        .collect()
                };
                FileMatch {
                    path: path.into(),
                    symbols,
                }
            })
            .collect();
        let relationships = exact.filter(|_| request.wants_relationships()).map(|path| {
            self.relationships(
                path,
                request.relationship_offset,
                request.relationship_limit.unwrap_or(RELATIONSHIP_PAGE_SIZE),
                request.selected_relationship_kind(),
                request.relationship_symbol.as_deref().map(str::trim),
            )
        });
        Search {
            status: self.status.clone(),
            files,
            edges: Vec::new(),
            excerpt: None,
            matched_count,
            next_offset: next_offset(offset, AGENT_FILES_PER_QUERY, matched_count),
            relationships,
        }
    }
    fn ranked_paths<'a>(
        &'a self,
        query: &str,
        terms: &[&str],
        all_terms: bool,
    ) -> Vec<(usize, &'a str)> {
        let symbol_scores: Vec<_> = terms
            .iter()
            .map(|term| {
                let mut scores = HashMap::<&str, usize>::new();
                for (name, locations) in &self.locations {
                    let exact = name.eq_ignore_ascii_case(term);
                    if !exact && !name.to_lowercase().contains(term) {
                        continue;
                    }
                    for (files, weight) in [
                        (&locations.definitions, if exact { 12 } else { 2 }),
                        (&locations.references, if exact { 6 } else { 2 }),
                    ] {
                        for file in files {
                            let score = scores.entry(file.as_ref()).or_default();
                            *score = (*score).max(weight);
                        }
                    }
                }
                scores
            })
            .collect();
        let mut ranked = Vec::new();
        for path in self.files.keys() {
            let lower = path.to_lowercase();
            if lower == query {
                ranked.push((usize::MAX, path.as_str()));
                continue;
            }
            let mut score = 0;
            for (term, symbols) in terms.iter().zip(&symbol_scores) {
                let matched = usize::from(lower.contains(term)) * 4
                    + symbols.get(path.as_str()).copied().unwrap_or(0);
                if all_terms && matched == 0 {
                    score = 0;
                    break;
                }
                score += matched;
            }
            if score > 0 || terms.is_empty() {
                ranked.push((score, path.as_str()));
            }
        }
        ranked.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(b.1)));
        ranked
    }

    fn search(
        &self,
        query: &str,
        exact: Option<&str>,
        offset: usize,
        relationship_offset: usize,
        full_file_outline: bool,
    ) -> Search {
        let terms: Vec<_> = query.split_whitespace().collect();
        let ranked = if let Some(path) = exact {
            self.files
                .get_key_value(path)
                .map(|(path, _)| (0, path.as_str()))
                .into_iter()
                .collect()
        } else {
            self.ranked_paths(query, &terms, false)
        };
        let matched_count = ranked.len();
        let offset = if exact.is_some() { 0 } else { offset };
        let ranked: Vec<_> = ranked
            .into_iter()
            .skip(offset)
            .take(MAX_FILES_PER_QUERY)
            .map(|(_, path)| (path, &self.files[path]))
            .collect();
        let relationships = exact.map(|path| {
            self.relationships(
                path,
                relationship_offset,
                RELATIONSHIP_PAGE_SIZE,
                None,
                None,
            )
        });
        let mut selected: HashSet<_> = ranked.iter().map(|(path, _)| *path).collect();
        let mut edges = Vec::new();
        let mut seen = HashSet::new();
        for edge in &self.dependencies {
            if edges.len() == 48 {
                break;
            }
            if !ranked
                .iter()
                .take(6)
                .any(|(path, _)| *path == edge.source || *path == edge.target)
            {
                continue;
            }
            let other = if selected.contains(edge.source.as_str()) {
                &edge.target
            } else {
                &edge.source
            };
            if selected.len() >= MAX_FILES_PER_QUERY && !selected.contains(other.as_str()) {
                continue;
            }
            selected.insert(other.as_str());
            edges.push(edge.clone());
        }
        for (path, file) in ranked.iter().take(6) {
            if edges.len() == 48 {
                break;
            }
            for symbol in file
                .symbols
                .iter()
                .filter(|symbol| {
                    terms.is_empty()
                        || exact.is_some()
                        || terms
                            .iter()
                            .any(|term| symbol.name.to_lowercase().contains(term))
                })
                .take(24)
            {
                let Some(locations) = self.locations.get(&symbol.name) else {
                    continue;
                };
                let candidates = if symbol.definition {
                    &locations.references
                } else {
                    &locations.definitions
                };
                for other in candidates {
                    let other = other.as_ref();
                    if other == *path {
                        continue;
                    }
                    if selected.len() >= MAX_FILES_PER_QUERY && !selected.contains(other) {
                        continue;
                    }
                    let (source, target) = if symbol.definition {
                        (other, *path)
                    } else {
                        (*path, other)
                    };
                    if seen.insert((source, target, symbol.name.as_str())) {
                        selected.insert(other);
                        edges.push(Edge {
                            source: source.to_owned(),
                            target: target.to_owned(),
                            symbol: symbol.name.clone(),
                            kind: "reference",
                        });
                    }
                    if edges.len() == 48 {
                        break;
                    }
                }
                if edges.len() == 48 {
                    break;
                }
            }
            if edges.len() == 48 {
                break;
            }
        }
        let seeds: HashSet<_> = ranked.iter().map(|(path, _)| *path).collect();
        let mut neighbors: Vec<_> = selected.difference(&seeds).copied().collect();
        neighbors.sort_unstable();
        let files = ranked
            .into_iter()
            .map(|(path, _)| path)
            .chain(neighbors)
            .map(|path| {
                let tags = &self.files[path].symbols;
                let matches = |tag: &Symbol| {
                    terms
                        .iter()
                        .any(|term| tag.name.to_lowercase().contains(term))
                };
                let symbols = tags
                    .iter()
                    .filter(|tag| matches(tag))
                    .chain(tags.iter().filter(|tag| tag.definition && !matches(tag)))
                    .take(if full_file_outline && exact == Some(path) {
                        tags.len()
                    } else {
                        16
                    })
                    .cloned()
                    .collect();
                FileMatch {
                    path: path.into(),
                    symbols,
                }
            })
            .collect();
        Search {
            status: self.status.clone(),
            files,
            edges,
            excerpt: None,
            matched_count,
            next_offset: next_offset(offset, MAX_FILES_PER_QUERY, matched_count),
            relationships,
        }
    }
}

fn next_offset(offset: usize, size: usize, total: usize) -> Option<usize> {
    let next = offset.saturating_add(size);
    (next < total).then_some(next)
}

fn read_excerpt(
    root: &Path,
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
) -> Result<Excerpt> {
    let start = start.unwrap_or(1);
    let end = end.unwrap_or(start.saturating_add(MAX_EXCERPT_LINES - 1));
    if start == 0 || end < start {
        return Err(Error::InvalidInput(
            "Select an increasing line range, starting at line 1 or later.",
        ));
    }
    let canonical = files::existing(root, path)?;
    if canonical != root.join(files::relative(path)?) || !canonical.is_file() {
        return Err(Error::InvalidInput("Select a regular indexed file."));
    }
    let source = read_source(&canonical).ok_or(Error::InvalidInput(
        "Code excerpts require a UTF-8 file up to 1 MiB.",
    ))?;
    let mut text = String::new();
    let mut last = start - 1;
    let mut lines = source.lines().skip(start - 1).peekable();
    for _ in 0..(end - start + 1).min(MAX_EXCERPT_LINES) {
        let Some(line) = lines.peek() else { break };
        if text.len() + line.len() + 1 > MAX_EXCERPT_BYTES {
            break;
        }
        text.push_str(line);
        text.push('\n');
        lines.next();
        last += 1;
    }
    if last < start {
        return Err(Error::InvalidInput(
            "This excerpt has no lines within the requested size.",
        ));
    }
    Ok(Excerpt {
        path: path.into(),
        start_line: start,
        end_line: last,
        next_start_line: (last < end && lines.peek().is_some()).then_some(last.saturating_add(1)),
        text,
    })
}

fn read_source(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_SOURCE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_SOURCE_BYTES || bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn configurations() -> HashMap<&'static str, TagsConfiguration> {
    let js = tree_sitter_javascript::TAGS_QUERY;
    let ts = format!("{js}\n{}", tree_sitter_typescript::TAGS_QUERY);
    [
        ("js", tree_sitter_javascript::LANGUAGE, js),
        (
            "ts",
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT,
            ts.as_str(),
        ),
        ("tsx", tree_sitter_typescript::LANGUAGE_TSX, ts.as_str()),
        (
            "rs",
            tree_sitter_rust::LANGUAGE,
            tree_sitter_rust::TAGS_QUERY,
        ),
        (
            "py",
            tree_sitter_python::LANGUAGE,
            tree_sitter_python::TAGS_QUERY,
        ),
        ("go", tree_sitter_go::LANGUAGE, tree_sitter_go::TAGS_QUERY),
        (
            "java",
            tree_sitter_java::LANGUAGE,
            tree_sitter_java::TAGS_QUERY,
        ),
    ]
    .into_iter()
    .filter_map(
        |(ext, language, query)| match TagsConfiguration::new(language.into(), query, "") {
            Ok(config) => Some((ext, config)),
            Err(error) => {
                tracing::warn!(ext, ?error, "Could not load code graph grammar");
                None
            }
        },
    )
    .collect()
}

fn analyze(
    path: &Path,
    configs: &HashMap<&str, TagsConfiguration>,
    context: &mut TagsContext,
) -> (Vec<Symbol>, Vec<imports::Import>) {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let extension = match extension.as_str() {
        "jsx" | "mjs" | "cjs" => "js",
        "mts" | "cts" => "ts",
        other => other,
    };
    let Some(config) = configs.get(extension) else {
        return (Vec::new(), Vec::new());
    };
    let Some(source) = read_source(path) else {
        return (Vec::new(), Vec::new());
    };
    let Ok((tags, _)) = context.generate_tags(config, source.as_bytes(), None) else {
        return (Vec::new(), Vec::new());
    };
    let line_starts: Vec<_> = std::iter::once(0)
        .chain(
            source
                .bytes()
                .enumerate()
                .filter_map(|(offset, byte)| (byte == b'\n').then_some(offset + 1)),
        )
        .collect();
    let line_at = |offset| line_starts.partition_point(|start| *start <= offset);
    let symbols = tags
        .filter_map(|tag| {
            let tag = tag.ok()?;
            let name = source.get(tag.name_range)?;
            (name.len() <= 200).then(|| Symbol {
                name: name.into(),
                kind: config.syntax_type_name(tag.syntax_type_id).into(),
                line: if tag.is_definition {
                    line_at(tag.range.start)
                } else {
                    tag.span.start.row + 1
                },
                end_line: tag
                    .is_definition
                    .then(|| line_at(tag.range.end.saturating_sub(1))),
                definition: tag.is_definition,
            })
        })
        .take(2048)
        .collect();
    let imports = imports::collect(extension, &config.language, &source);
    (symbols, imports)
}

fn build_and_watch(root: &Path, cache: &Path, graph: std::sync::Weak<RwLock<Graph>>) {
    let (send, receive) = mpsc::sync_channel(1024);
    let overflow = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let overflow_signal = overflow.clone();
    let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.as_ref().is_ok_and(|event| {
            matches!(
                event.kind,
                EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_))
            )
        }) {
            return;
        }
        if let Err(mpsc::TrySendError::Full(_)) = send.try_send(event) {
            overflow_signal.store(true, std::sync::atomic::Ordering::Release);
        }
    })
    .and_then(|mut watcher| {
        watcher.watch(root, RecursiveMode::Recursive)?;
        Ok(watcher)
    });
    let configs = configurations();
    let mut context = TagsContext::new();
    if let Some(index) = graph.upgrade() {
        index.write().unwrap().status.watching = watcher.is_ok();
        let cached = load_cache(cache);
        rebuild(root, &index, &configs, &mut context, cached);
        save_cache(cache, &index);
    }
    let Ok(_watcher) = watcher else { return };
    let mut dirty = false;
    let mut last_change = Instant::now();
    while graph.strong_count() > 0 {
        let event = match receive.recv_timeout(Duration::from_millis(300)) {
            Ok(event) => event,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if dirty
                    && last_change.elapsed() >= Duration::from_secs(1)
                    && let Some(index) = graph.upgrade()
                {
                    save_cache(cache, &index);
                    dirty = false;
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        std::thread::sleep(Duration::from_millis(140));
        let Some(index) = graph.upgrade() else { return };
        let mut changed = HashSet::new();
        let mut rescan = overflow.swap(false, std::sync::atomic::Ordering::AcqRel);
        for event in std::iter::once(event).chain(receive.try_iter()) {
            let Ok(event) = event else {
                rescan = true;
                continue;
            };
            if event.need_rescan() {
                rescan = true;
            }
            for path in event.paths {
                let Some(relative) = path
                    .strip_prefix(root)
                    .ok()
                    .filter(|path| included_path(path))
                else {
                    continue;
                };
                let Some(relative) = relative.to_str().map(files::portable_path) else {
                    continue;
                };
                if matches!(
                    event.kind,
                    EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Any)
                ) && index.read().unwrap().files.contains_key(&relative)
                    && !relative.ends_with(".gitignore")
                    && !relative.ends_with(".ignore")
                {
                    changed.insert(relative);
                } else {
                    rescan = true;
                }
            }
        }
        if rescan {
            dirty |= rebuild(root, &index, &configs, &mut context, BTreeMap::new());
        } else if !changed.is_empty() {
            index.write().unwrap().status.building = true;
            let count = changed.len();
            for (position, path) in changed.into_iter().enumerate() {
                let file = index_file(root, &path, &configs, &mut context);
                let mut state = index.write().unwrap();
                if let Some(file) = file {
                    state.files.insert(path, file);
                } else {
                    state.files.remove(&path);
                }
                state.status.progress = Some(((position + 1) * 100 / count) as u8);
            }
            finish(root, &mut index.write().unwrap(), false);
            dirty = true;
        }
        last_change = Instant::now();
    }
}

fn included_path(path: &Path) -> bool {
    files::safe_reference(path)
        && !path.components().any(|part| {
            matches!(
                part.as_os_str().to_str(),
                Some(".git" | "node_modules" | "target" | ".venv" | "dist" | "build" | "vendor")
            )
        })
}

fn index_file(
    root: &Path,
    path: &str,
    configs: &HashMap<&str, TagsConfiguration>,
    context: &mut TagsContext,
) -> Option<IndexedFile> {
    let relative = files::relative(path).ok()?;
    let resolved = files::existing(root, path).ok()?;
    if resolved != root.join(relative) {
        return None;
    }
    let metadata = fs::symlink_metadata(&resolved).ok()?;
    if !metadata.file_type().is_file() {
        return None;
    }
    let stamp = metadata
        .modified()
        .ok()
        .map(|modified| (modified, metadata.len()));
    let (symbols, imports) = if metadata.len() <= MAX_SOURCE_BYTES {
        analyze(&resolved, configs, context)
    } else {
        (Vec::new(), Vec::new())
    };
    Some(IndexedFile {
        stamp,
        symbols,
        imports,
    })
}

fn rebuild(
    root: &Path,
    graph: &RwLock<Graph>,
    configs: &HashMap<&str, TagsConfiguration>,
    context: &mut TagsContext,
    mut cached: BTreeMap<String, IndexedFile>,
) -> bool {
    {
        let mut state = graph.write().unwrap();
        state.status.building = true;
        state.status.progress = None;
    }
    let mut partial = false;
    let root_path = root.to_owned();
    let entries: Vec<_> = WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            entry
                .path()
                .strip_prefix(&root_path)
                .is_ok_and(included_path)
        })
        .build()
        .filter_map(|entry| {
            let Ok(entry) = entry else {
                partial = true;
                return None;
            };
            if !entry.file_type()?.is_file() {
                return None;
            }
            Some(files::portable_path(
                entry.path().strip_prefix(root).ok()?.to_str()?,
            ))
        })
        .collect();
    let mut live = HashSet::new();
    let mut dirty = false;
    let count = entries.len().max(1);
    for (position, path) in entries.into_iter().enumerate() {
        let stamp = fs::metadata(root.join(&path)).ok().and_then(|metadata| {
            metadata
                .modified()
                .ok()
                .map(|modified| (modified, metadata.len()))
        });
        let unchanged = stamp.is_some()
            && graph
                .read()
                .unwrap()
                .files
                .get(&path)
                .is_some_and(|file| file.stamp == stamp);
        if unchanged {
            live.insert(path);
        } else if let Some(file) = cached
            .remove(&path)
            .filter(|file| stamp.is_some() && file.stamp == stamp)
            .filter(|_| {
                files::existing(root, &path).is_ok_and(|candidate| candidate == root.join(&path))
            })
            .or_else(|| index_file(root, &path, configs, context))
        {
            dirty = true;
            live.insert(path.clone());
            graph.write().unwrap().files.insert(path, file);
        }
        if position % 32 == 0 {
            graph.write().unwrap().status.progress = Some((position * 100 / count) as u8);
        }
    }
    let mut state = graph.write().unwrap();
    dirty |= state.files.len() != live.len();
    state.files.retain(|path, _| live.contains(path));
    state.status.partial = partial;
    finish(root, &mut state, partial);
    dirty
}

const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

fn load_cache(path: &Path) -> BTreeMap<String, IndexedFile> {
    let Some(file) = File::open(path).ok().filter(|file| {
        file.metadata()
            .is_ok_and(|info| info.len() <= MAX_CACHE_BYTES)
    }) else {
        return BTreeMap::new();
    };
    serde_json::from_reader(file.take(MAX_CACHE_BYTES)).unwrap_or_default()
}

fn save_cache(path: &Path, graph: &RwLock<Graph>) {
    let Some(directory) = path.parent() else {
        return;
    };
    let temporary = directory.join(format!(".{}.tmp", Uuid::new_v4()));
    let result = (|| -> Result<()> {
        fs::create_dir_all(directory)?;
        let file = std::io::BufWriter::new(File::create(&temporary)?);
        let mut file = file;
        serde_json::to_writer(&mut file, &graph.read().unwrap().files)?;
        let file = file.into_inner().map_err(|error| error.into_error())?;
        if file.metadata()?.len() > MAX_CACHE_BYTES {
            fs::remove_file(&temporary)?;
            return Ok(());
        }
        fs::rename(&temporary, path)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        tracing::debug!(?error, "Could not cache the code graph");
    }
}

fn finish(root: &Path, graph: &mut Graph, partial: bool) {
    graph.locations.clear();
    graph.dependencies.clear();
    let resolver = imports::resolver(root);
    for (path, file) in &graph.files {
        let shared_path: Arc<str> = Arc::from(path.as_str());
        let mut targets = HashSet::new();
        for import in &file.imports {
            if let Some(target) = imports::resolve(root, path, import, &resolver, |path| {
                graph.files.contains_key(path)
            }) && target != *path
                && targets.insert(target.clone())
            {
                graph.dependencies.push(Edge {
                    source: path.clone(),
                    target,
                    symbol: "imports".into(),
                    kind: "import",
                });
            }
        }
        for symbol in &file.symbols {
            let locations = graph.locations.entry(symbol.name.clone()).or_default();
            let files = if symbol.definition {
                &mut locations.definitions
            } else {
                &mut locations.references
            };
            if files.last() != Some(&shared_path) {
                files.push(shared_path.clone());
            }
        }
    }
    graph.status.partial |= partial;
    graph.status.building = false;
    graph.status.progress = Some(100);
    graph.status.file_count = graph.files.len();
    graph.status.revision += 1;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_omits_unrelated_symbols_and_dependencies_from_tool_output() {
        let mut graph = Graph::default();
        for index in 0..30 {
            let path = format!("src/queue-{index:02}.ts");
            let symbols = (0..24)
                .map(|id| Symbol {
                    name: if id == 0 {
                        "changeQueue".into()
                    } else {
                        format!("unrelatedFunction{id}")
                    },
                    kind: "function".into(),
                    line: id + 1,
                    end_line: Some(id + 1),
                    definition: true,
                })
                .collect();
            graph.files.insert(
                path,
                IndexedFile {
                    stamp: None,
                    imports: Vec::new(),
                    symbols,
                },
            );
        }
        finish(Path::new("."), &mut graph, false);

        let verbose = graph.search("queue", None, 0, 0, false);
        let compact = graph.compact_search("queue", None, &Request::default());
        assert_eq!(compact.matched_count, verbose.matched_count);
        assert_eq!(compact.files[0].path, verbose.files[0].path);
        assert_eq!(compact.next_offset, Some(6));
        assert!(
            compact
                .files
                .iter()
                .all(|file| file.symbols.len() == 1 && file.symbols[0].name == "changeQueue")
        );
        assert!(compact.edges.is_empty() && compact.relationships.is_none());
        let before = serde_json::to_vec(&verbose).unwrap().len();
        let after = serde_json::to_vec(&compact).unwrap().len();
        println!("Discovery response bytes on the same fixture: {before} verbose, {after} compact");
        assert!(after * 4 < before);
    }

    #[test]
    fn queries_can_reach_late_files_and_imports_without_returning_the_whole_graph() {
        let mut graph = Graph::default();
        for index in 0..2050 {
            graph.files.insert(
                format!("src/file-{index:04}.ts"),
                IndexedFile {
                    stamp: None,
                    symbols: Vec::new(),
                    imports: Vec::new(),
                },
            );
        }
        let source = "src/file-0000.ts";
        for index in 1..=30 {
            graph.dependencies.push(Edge {
                source: source.into(),
                target: format!("src/file-{index:04}.ts"),
                symbol: "imports".into(),
                kind: "import",
            });
        }

        let last_page = graph.search("file", None, 2040, 0, false);
        assert_eq!(last_page.matched_count, 2050);
        assert_eq!(last_page.files.len(), 10);
        assert_eq!(last_page.files.last().unwrap().path, "src/file-2049.ts");
        assert_eq!(last_page.next_offset, None);

        let first_imports = graph
            .search("", Some(source), 0, 0, false)
            .relationships
            .unwrap();
        assert_eq!(first_imports.edges.len(), 24);
        assert_eq!(first_imports.next_offset, Some(24));
        let remaining_imports = graph
            .search("", Some(source), 0, 24, false)
            .relationships
            .unwrap();
        assert_eq!(remaining_imports.edges.len(), 6);
        assert_eq!(
            remaining_imports.edges.last().unwrap().target,
            "src/file-0030.ts"
        );
        assert_eq!(remaining_imports.next_offset, None);

        let filtered_request = Request {
            relationship_kind: Some(RelationshipKind::Imports),
            relationship_limit: Some(3),
            ..Request::default()
        };
        let first = graph
            .compact_search("", Some(source), &filtered_request)
            .relationships
            .unwrap();
        assert_eq!(first.total, 30);
        assert_eq!(first.next_offset, Some(3));
        let second = graph
            .compact_search(
                "",
                Some(source),
                &Request {
                    relationship_offset: first.next_offset.unwrap(),
                    ..filtered_request
                },
            )
            .relationships
            .unwrap();
        assert_eq!(second.edges[0].target, "src/file-0004.ts");
        assert_eq!(second.next_offset, Some(6));
    }
}
mod imports;
