use std::fs;

use serde_json::{Value, json};

use super::*;
use crate::backend::{tests::TestDirectory, workspaces};

fn node(kind: NodeKind, title: &str, content: &str) -> Node {
    Node {
        id: Uuid::new_v4(),
        kind,
        title: title.into(),
        content: content.into(),
    }
}

fn edge(source: &Node, target: &Node, relation: &str) -> Edge {
    Edge {
        id: Uuid::new_v4(),
        source: source.id,
        target: target.id,
        relation: relation.into(),
    }
}

#[test]
fn standalone_prompt_context_is_global_only() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let global = node(
        NodeKind::Fact,
        "Local-first",
        "Keep personal history on-device.",
    );
    apply(
        &store,
        Scope::Global,
        vec![Edit::UpsertNode { node: global }],
        0,
    )
    .unwrap();

    let included = prompt_graphs(&store, None, "local-first", true, false).unwrap();
    assert!(included.global.is_some());
    assert!(included.project.is_none());
    assert!(prompt_graphs(&store, None, "local-first", true, true).is_err());
}

#[test]
fn typed_nodes_and_relationships_are_atomic_and_survive_reload() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("project")).unwrap();
    let project = Scope::Workspace {
        workspace_id: workspace.id,
    };
    let first = node(
        NodeKind::Decision,
        "Use Tauri",
        "Keep the desktop backend in Rust.",
    );
    let second = node(
        NodeKind::Fact,
        "Desktop build",
        "Build the workspace with Cargo.",
    );
    let global = node(
        NodeKind::Preference,
        "Use concise responses",
        "Lead with the result.",
    );
    let relation = edge(&first, &second, "builds with");
    apply(
        &store,
        Scope::Global,
        vec![Edit::UpsertNode {
            node: global.clone(),
        }],
        0,
    )
    .unwrap();

    let created = apply(
        &store,
        project,
        vec![
            Edit::UpsertEdge {
                edge: relation.clone(),
            },
            Edit::UpsertNode {
                node: first.clone(),
            },
            Edit::UpsertNode {
                node: second.clone(),
            },
        ],
        0,
    )
    .unwrap();
    assert_eq!(created.revision, 1);
    assert_eq!(created.edges.as_slice(), std::slice::from_ref(&relation));
    let reloaded = get(&temp.store(), project).unwrap();
    assert_eq!(reloaded.nodes, created.nodes);
    assert_eq!(reloaded.edges, created.edges);

    let mut updated = first.clone();
    updated.content = "Updated text".into();
    let alien = edge(&first, &global, "uses");
    assert!(matches!(
        apply(
            &store,
            project,
            vec![
                Edit::UpsertNode {
                    node: updated.clone()
                },
                Edit::UpsertEdge { edge: alien },
            ],
            1
        ),
        Err(Error::InvalidInput(_))
    ));
    assert_eq!(get(&store, project).unwrap().nodes, created.nodes);
    assert_eq!(get(&store, project).unwrap().revision, 1);

    let renamed_relation = Edge {
        relation: "built using".into(),
        ..relation.clone()
    };
    let result = apply(
        &store,
        project,
        vec![
            Edit::UpsertNode {
                node: updated.clone(),
            },
            Edit::UpsertEdge {
                edge: renamed_relation.clone(),
            },
        ],
        1,
    )
    .unwrap();
    assert_eq!(result.nodes, [updated.clone(), second]);
    assert_eq!(result.edges, [renamed_relation]);
    let result = apply(&store, project, vec![Edit::RemoveNode { id: first.id }], 2).unwrap();
    assert_eq!(result.revision, 3);
    assert!(result.edges.is_empty());
    assert_eq!(result.nodes.len(), 1);
    assert_eq!(get(&store, Scope::Global).unwrap().nodes, [global]);
}

#[test]
fn legacy_text_keeps_its_contents_and_revision_when_migrated() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("project")).unwrap();
    let path = store.directory().join("backend.json");
    let mut legacy: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    legacy["version"] = json!(1);
    legacy["memories"] = json!({
        "global":{"revision":7,"markdown":"# Old global\nRemember this."},
        "workspaces":{ (workspace.id.to_string()): {"revision":2,"markdown":"Project details"} },
    });
    fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    let first = view(&store, Some(workspace.id)).unwrap();
    let reopened = view(&temp.store(), Some(workspace.id)).unwrap();
    assert_eq!(first.global.nodes, reopened.global.nodes);
    assert_eq!(first.global.revision, 7);
    assert_eq!(
        first.global.nodes[0].content,
        "# Old global\nRemember this."
    );
    assert_eq!(first.global.nodes[0].kind, NodeKind::Note);
    let project = first.project.unwrap();
    assert_eq!(project.graph.revision, 2);
    assert_eq!(project.graph.nodes[0].content, "Project details");
    apply(
        &store,
        Scope::Global,
        vec![Edit::UpsertNode {
            node: node(NodeKind::Fact, "Another node", "New graph record"),
        }],
        7,
    )
    .unwrap();
    let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved["version"], 2);
    assert!(saved["memories"]["global"].get("markdown").is_none());
    assert_eq!(
        saved["memories"]["global"]["nodes"][0]["content"],
        "# Old global\nRemember this."
    );
    assert_eq!(
        saved["memories"]["workspaces"][workspace.id.to_string()]["nodes"][0]["content"],
        "Project details"
    );
}

#[test]
fn search_and_prompt_retrieve_matches_with_one_hop_of_relationships() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("project")).unwrap();
    let scope = Scope::Workspace {
        workspace_id: workspace.id,
    };
    let build = node(
        NodeKind::Fact,
        "Cargo build",
        "Command for compiling a release.",
    );
    let platform = node(
        NodeKind::Decision,
        "Native Windows target",
        "Use the system toolchain.",
    );
    let distant = node(NodeKind::Note, "Unrelated design", "A separate decision.");
    let related = edge(&platform, &build, "requires");
    let second_hop = edge(&platform, &distant, "related to");
    apply(
        &store,
        scope,
        vec![
            Edit::UpsertNode {
                node: build.clone(),
            },
            Edit::UpsertNode {
                node: platform.clone(),
            },
            Edit::UpsertNode { node: distant },
            Edit::UpsertEdge {
                edge: related.clone(),
            },
            Edit::UpsertEdge { edge: second_hop },
        ],
        0,
    )
    .unwrap();
    let matches = search(&store, scope, "CARGO").unwrap();
    assert_eq!(matches.nodes, [build.clone(), platform]);
    assert_eq!(matches.edges.as_slice(), std::slice::from_ref(&related));
    assert!(search(&store, scope, "unknown").unwrap().nodes.is_empty());
    assert!(matches!(
        search(&store, scope, "..."),
        Err(Error::InvalidInput(_))
    ));

    let included = prompt_graphs(&store, Some(workspace.id), "Cargo", false, true).unwrap();
    assert!(included.global.is_none());
    assert_eq!(included.project.unwrap().edges, [related]);
}

#[test]
fn long_node_text_is_preserved_locally_and_bounded_in_prompt_context() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let workspace = workspaces::open(&store, &temp.workspace("project")).unwrap();
    let original = "界".repeat(1600);
    apply(
        &store,
        Scope::Global,
        vec![Edit::UpsertNode {
            node: node(NodeKind::Note, "Unicode excerpt", &original),
        }],
        0,
    )
    .unwrap();
    let included = prompt_graphs(&store, Some(workspace.id), "Unicode", true, false).unwrap();
    let excerpt = &included.global.unwrap().nodes[0].content;
    assert!(excerpt.ends_with('…'));
    assert!(original.starts_with(excerpt.trim_end_matches('…')));
    assert_eq!(
        get(&store, Scope::Global).unwrap().nodes[0].content,
        original
    );
}
