use std::{cmp::Reverse, collections::HashSet};

use super::graph::{Graph, Node};

const MAX_NODES: usize = 12;
const MAX_MATCHES: usize = 8;
const MAX_PROMPT_EDGES: usize = 24;
const MAX_PROMPT_NODE_BYTES: usize = 2048;

pub(super) fn terms(text: &str) -> HashSet<String> {
    text.split(|character: char| !character.is_alphanumeric())
        .filter(|term| !term.is_empty())
        .map(str::to_lowercase)
        .collect()
}

pub(super) fn select(graph: &Graph, query: &str, fallback: bool) -> Graph {
    let query = terms(query);
    let mut ranked: Vec<_> = graph
        .nodes
        .iter()
        .enumerate()
        .filter_map(|(index, node)| {
            let title = terms(&node.title);
            let content = terms(&node.content);
            let score =
                3 * title.intersection(&query).count() + content.intersection(&query).count();
            (score > 0).then_some((Reverse(score), Reverse(index), node))
        })
        .collect();
    ranked.sort_unstable_by_key(|(score, index, _)| (*score, *index));
    let mut selected: Vec<&Node> = ranked
        .into_iter()
        .take(MAX_MATCHES)
        .map(|(_, _, node)| node)
        .collect();
    if selected.is_empty() && fallback {
        selected.extend(graph.nodes.iter().rev().take(MAX_NODES));
    }

    let mut ids: HashSet<_> = selected.iter().map(|node| node.id).collect();
    let seeds = ids.clone();
    for edge in &graph.edges {
        if selected.len() == MAX_NODES {
            break;
        }
        let adjacent = match (seeds.contains(&edge.source), seeds.contains(&edge.target)) {
            (true, false) => edge.target,
            (false, true) => edge.source,
            _ => continue,
        };
        if let Some(node) = graph.nodes.iter().find(|node| node.id == adjacent)
            && ids.insert(adjacent)
        {
            selected.push(node);
        }
    }

    Graph {
        revision: graph.revision,
        nodes: selected.into_iter().cloned().collect(),
        edges: graph
            .edges
            .iter()
            .filter(|edge| ids.contains(&edge.source) && ids.contains(&edge.target))
            .cloned()
            .collect(),
    }
}

pub(super) fn for_prompt(graph: &Graph, query: &str) -> Graph {
    let mut selected = select(graph, query, true);
    selected.edges.truncate(MAX_PROMPT_EDGES);
    for node in &mut selected.nodes {
        if node.content.len() > MAX_PROMPT_NODE_BYTES {
            node.content
                .truncate(node.content.floor_char_boundary(MAX_PROMPT_NODE_BYTES));
            node.content.push('…');
        }
    }
    selected
}
