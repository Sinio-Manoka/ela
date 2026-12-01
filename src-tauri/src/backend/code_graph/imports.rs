use std::{path::Path, sync::Arc};

use oxc_resolver::{ResolveOptions, Resolver, Restriction, TsconfigDiscovery};
use serde::{Deserialize, Serialize};
use tree_sitter::{Language, Node, Parser};

use super::super::files;

#[derive(Serialize, Deserialize)]
pub(super) enum Import {
    JavaScript(String),
    RustModule(String),
    RustUse(String),
}

pub(super) fn collect(extension: &str, language: &Language, source: &str) -> Vec<Import> {
    if !matches!(extension, "js" | "ts" | "tsx" | "rs") {
        return Vec::new();
    }
    let mut parser = Parser::new();
    if parser.set_language(language).is_err() {
        return Vec::new();
    }
    let Some(tree) = parser.parse(source, None) else {
        return Vec::new();
    };
    let mut cursor = tree.walk();
    let mut imports = Vec::new();
    loop {
        let node = cursor.node();
        let import = if extension == "rs" {
            match node.kind() {
                "mod_item"
                    if node.child_by_field_name("body").is_none()
                        && node
                            .parent()
                            .is_some_and(|parent| parent.kind() == "source_file") =>
                {
                    node.child_by_field_name("name")
                        .and_then(|name| text(name, source))
                        .map(|name| Import::RustModule(name.into()))
                }
                "use_declaration" => node
                    .child_by_field_name("argument")
                    .and_then(|name| text(name, source))
                    .map(|name| Import::RustUse(name.into())),
                _ => None,
            }
        } else {
            let specifier = match node.kind() {
                "import_statement" | "export_statement" => node.child_by_field_name("source"),
                "call_expression"
                    if node
                        .child_by_field_name("function")
                        .and_then(|function| text(function, source))
                        .is_some_and(|function| matches!(function, "require" | "import")) =>
                {
                    node.child_by_field_name("arguments")
                        .and_then(|arguments| arguments.named_child(0))
                }
                _ => None,
            };
            specifier
                .filter(|specifier| specifier.kind() == "string")
                .and_then(|specifier| text(specifier, source))
                .and_then(|value| value.get(1..value.len().checked_sub(1)?))
                .filter(|value| {
                    !value.is_empty() && value.len() <= 512 && !value.contains(['\\', '\0'])
                })
                .map(|value| Import::JavaScript(value.into()))
        };
        if let Some(import) = import {
            imports.push(import);
        }
        if imports.len() == 512 {
            break;
        }
        if cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                return imports;
            }
        }
    }
    imports
}

fn text<'a>(node: Node<'_>, source: &'a str) -> Option<&'a str> {
    source.get(node.byte_range())
}

pub(super) fn resolver(root: &Path) -> Resolver {
    let root = root.to_owned();
    Resolver::new(ResolveOptions {
        tsconfig: Some(TsconfigDiscovery::Auto),
        extensions: [
            ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
        extension_alias: [
            (".js", &[".ts", ".tsx", ".js"][..]),
            (".mjs", &[".mts", ".mjs"][..]),
            (".cjs", &[".cts", ".cjs"][..]),
        ]
        .into_iter()
        .map(|(from, to)| (from.into(), to.iter().map(|ext| (*ext).into()).collect()))
        .collect(),
        condition_names: ["types", "import", "require", "default"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        restrictions: vec![Restriction::Fn(Arc::new(move |path| {
            dunce::simplified(path).starts_with(&root)
        }))],
        ..ResolveOptions::default()
    })
}

pub(super) fn resolve(
    root: &Path,
    source: &str,
    import: &Import,
    resolver: &Resolver,
    indexed: impl Fn(&str) -> bool,
) -> Option<String> {
    let source_path = Path::new(source);
    if let Import::JavaScript(specifier) = import {
        let resolution = resolver
            .resolve_file(root.join(source_path), specifier)
            .ok()?;
        let relative = dunce::simplified(resolution.path())
            .strip_prefix(root)
            .ok()?
            .to_str()?;
        let relative = files::portable_path(relative);
        return indexed(&relative).then_some(relative);
    }
    let parent = source_path.parent()?;
    let module_dir = match source_path.file_name()?.to_str()? {
        "lib.rs" | "main.rs" | "mod.rs" => parent.to_owned(),
        _ => parent.join(source_path.file_stem()?),
    };
    let target = match import {
        Import::RustModule(name) => module_dir.join(name),
        Import::RustUse(argument) => {
            let prefix = argument
                .split(['{', '*', ' '])
                .next()?
                .trim_end_matches("::");
            let mut parts = prefix.split("::");
            let base = match parts.next()? {
                "self" => module_dir,
                "super" => module_dir.parent()?.to_owned(),
                "crate" => source_path
                    .ancestors()
                    .find(|ancestor| ancestor.file_name() == Some("src".as_ref()))?
                    .to_owned(),
                _ => return None,
            };
            let mut path = base;
            for part in parts {
                if part == "super" {
                    if !path.pop() {
                        return None;
                    }
                } else if part == "self" {
                    continue;
                } else {
                    path.push(part);
                }
            }
            path
        }
        Import::JavaScript(_) => return None,
    };
    for path in target
        .ancestors()
        .take(if matches!(import, Import::RustModule(_)) {
            1
        } else {
            target.components().count().saturating_sub(1)
        })
    {
        let relative = files::portable_path(path.to_str()?);
        for candidate in [format!("{relative}.rs"), format!("{relative}/mod.rs")] {
            if candidate != source && indexed(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}
