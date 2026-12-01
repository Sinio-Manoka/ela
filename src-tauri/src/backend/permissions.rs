use std::collections::HashMap;

use globset::GlobBuilder;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    store::Store,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum PermissionMode {
    /// Let the AI runtime decide when to ask; saved allow/deny rules still apply.
    Auto,
    /// Ask for review on every tool call unless matched by a saved always-allow rule.
    #[default]
    Ask,
    /// Allow all workspace-scoped tool calls unless blocked by a deny rule.
    AllowAll,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum ToolCategory {
    #[default]
    Any,
    Command,
    FileWrite,
    FileRead,
    Mcp,
    Web,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum RuleAction {
    Allow,
    Deny,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct PermissionRule {
    pub id: Uuid,
    pub tool: ToolCategory,
    /// Optional glob pattern matched against command string, file path, or tool name.
    /// When omitted or "*", matches every call in `tool`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct PolicyLevel {
    /// `None` means inherit from parent scope (Global defaults to `Auto`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    #[serde(default)]
    pub allow: Vec<PermissionRule>,
    #[serde(default)]
    pub deny: Vec<PermissionRule>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PermissionState {
    #[serde(default = "default_global_policy")]
    pub global: PolicyLevel,
    #[serde(default)]
    pub workspaces: HashMap<Uuid, PolicyLevel>,
    #[serde(default)]
    pub sessions: HashMap<Uuid, PolicyLevel>,
}

fn default_global_policy() -> PolicyLevel {
    PolicyLevel {
        mode: Some(PermissionMode::Ask),
        allow: Vec::new(),
        deny: Vec::new(),
    }
}

impl Default for PermissionState {
    fn default() -> Self {
        Self {
            global: default_global_policy(),
            workspaces: HashMap::new(),
            sessions: HashMap::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "scope",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum PermissionScope {
    Global,
    Workspace { workspace_id: Uuid },
    Session { session_id: Uuid },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PermissionView {
    pub scope: PermissionScope,
    pub policy: PolicyLevel,
    pub effective_mode: PermissionMode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PermissionRequest {
    pub tool: ToolCategory,
    pub targets: Vec<String>,
    pub can_allow: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Verdict {
    Allow,
    Ask,
    Deny,
}

pub(super) fn get(store: &Store, scope: PermissionScope) -> Result<PermissionView> {
    store.read(|data| {
        let (policy, effective_mode) = match scope {
            PermissionScope::Global => {
                let policy = data.permissions.global.clone();
                let mode = policy.mode.unwrap_or(PermissionMode::Ask);
                (policy, mode)
            }
            PermissionScope::Workspace { workspace_id } => {
                data.workspaces.get(workspace_id)?;
                let policy = data
                    .permissions
                    .workspaces
                    .get(&workspace_id)
                    .cloned()
                    .unwrap_or_default();
                let mode = policy
                    .mode
                    .or(data.permissions.global.mode)
                    .unwrap_or(PermissionMode::Ask);
                (policy, mode)
            }
            PermissionScope::Session { session_id } => {
                let session = data
                    .sessions
                    .get(session_id)
                    .ok_or(Error::NotFound("Session not found."))?;
                let workspace_mode = session
                    .workspace_id
                    .and_then(|workspace_id| data.permissions.workspaces.get(&workspace_id))
                    .and_then(|policy| policy.mode);
                if session.workspace_id.is_none() {
                    return Ok(PermissionView {
                        scope,
                        policy: PolicyLevel::default(),
                        effective_mode: PermissionMode::Ask,
                    });
                }
                let policy = data
                    .permissions
                    .sessions
                    .get(&session_id)
                    .cloned()
                    .unwrap_or_default();
                let mode = policy
                    .mode
                    .or(workspace_mode)
                    .or(data.permissions.global.mode)
                    .unwrap_or(PermissionMode::Ask);
                (policy, mode)
            }
        };
        Ok(PermissionView {
            scope,
            policy,
            effective_mode,
        })
    })
}

pub(super) fn set_mode(
    store: &Store,
    scope: PermissionScope,
    mode: Option<PermissionMode>,
) -> Result<PermissionView> {
    store.update(|data| {
        validate_scope(data, scope)?;
        let level = level_mut(&mut data.permissions, scope);
        level.mode = match scope {
            PermissionScope::Global => Some(mode.unwrap_or(PermissionMode::Ask)),
            PermissionScope::Workspace { .. } | PermissionScope::Session { .. } => mode,
        };
        Ok(())
    })?;
    get(store, scope)
}

pub(super) fn add_rule(
    store: &Store,
    scope: PermissionScope,
    action: RuleAction,
    tool: ToolCategory,
    pattern: Option<String>,
    note: Option<String>,
) -> Result<PermissionView> {
    let cleaned_pattern = clean_optional(pattern, 256)?;
    if let Some(ref pat) = cleaned_pattern {
        validate_glob(pat)?;
    }
    let cleaned_note = clean_optional(note, 200)?;

    store.update(|data| {
        validate_scope(data, scope)?;
        let level = level_mut(&mut data.permissions, scope);
        let list = match action {
            RuleAction::Allow => &mut level.allow,
            RuleAction::Deny => &mut level.deny,
        };
        // Avoid exact duplicate rules at the same scope.
        let duplicate = list
            .iter()
            .any(|rule| rule.tool == tool && rule.pattern == cleaned_pattern);
        if !duplicate {
            list.push(PermissionRule {
                id: Uuid::new_v4(),
                tool,
                pattern: cleaned_pattern,
                note: cleaned_note,
            });
        }
        Ok(())
    })?;
    get(store, scope)
}

pub(super) fn remove_rule(
    store: &Store,
    scope: PermissionScope,
    rule_id: Uuid,
) -> Result<PermissionView> {
    store.update(|data| {
        validate_scope(data, scope)?;
        let level = level_mut(&mut data.permissions, scope);
        let before = level.allow.len() + level.deny.len();
        level.allow.retain(|rule| rule.id != rule_id);
        level.deny.retain(|rule| rule.id != rule_id);
        if level.allow.len() + level.deny.len() == before {
            return Err(Error::NotFound("Permission rule not found."));
        }
        Ok(())
    })?;
    get(store, scope)
}

pub(super) fn evaluate(
    store: &Store,
    workspace_id: Option<Uuid>,
    session_id: Uuid,
    request: &PermissionRequest,
) -> Result<Verdict> {
    let Some(workspace_id) = workspace_id else {
        if request.tool == ToolCategory::Mcp {
            return store.read(|data| {
                let state = PermissionState {
                    global: PolicyLevel {
                        mode: if is_knowledge_edit(request) { data.permissions.global.mode } else { Some(PermissionMode::Ask) },
                        ..data.permissions.global.clone()
                    },
                    workspaces: HashMap::new(),
                    sessions: HashMap::new(),
                };
                Ok(evaluate_state(&state, Uuid::nil(), session_id, request))
            });
        }
        return Ok(Verdict::Deny);
    };
    store.read(|data| {
        Ok(evaluate_state(
            &data.permissions,
            workspace_id,
            session_id,
            request,
        ))
    })
}

fn is_knowledge_edit(request: &PermissionRequest) -> bool {
    request.tool == ToolCategory::Mcp && request.targets == ["mcp:ela:edit_knowledge"]
}

pub(super) fn evaluate_state(
    state: &PermissionState,
    workspace_id: Uuid,
    session_id: Uuid,
    request: &PermissionRequest,
) -> Verdict {
    let session = state.sessions.get(&session_id);
    let workspace = state.workspaces.get(&workspace_id);
    let global = &state.global;

    let levels: [Option<&PolicyLevel>; 3] = [session, workspace, Some(global)];

    // 1. Deny rules across Session → Workspace → Global always win.
    for level in levels.into_iter().flatten() {
        if level.deny.iter().any(|rule| {
            category_matches(rule, request)
                && (is_unconditional(rule)
                    || request
                        .targets
                        .iter()
                        .any(|target| pattern_matches(rule, target)))
        }) {
            return Verdict::Deny;
        }
    }

    let effective_mode = session
        .and_then(|p| p.mode)
        .or_else(|| workspace.and_then(|p| p.mode))
        .or(global.mode)
        .unwrap_or(PermissionMode::Ask);

    if is_knowledge_edit(request) {
        return match effective_mode {
            PermissionMode::Auto | PermissionMode::AllowAll if request.can_allow => Verdict::Allow,
            _ => Verdict::Ask,
        };
    }

    // 2. Saved Always-Allow rules across Session → Workspace → Global.
    if request.can_allow {
        for level in levels.into_iter().flatten() {
            if level.allow.iter().any(|rule| {
                category_matches(rule, request)
                    && (is_unconditional(rule)
                        || (!request.targets.is_empty()
                            && request
                                .targets
                                .iter()
                                .all(|target| pattern_matches(rule, target))))
            }) {
                return Verdict::Allow;
            }
        }
    }

    match effective_mode {
        PermissionMode::AllowAll => {
            if request.can_allow {
                Verdict::Allow
            } else {
                Verdict::Ask
            }
        }
        PermissionMode::Auto | PermissionMode::Ask => Verdict::Ask,
    }
}

fn category_matches(rule: &PermissionRule, request: &PermissionRequest) -> bool {
    rule.tool == ToolCategory::Any || rule.tool == request.tool
}

fn is_unconditional(rule: &PermissionRule) -> bool {
    matches!(rule.pattern.as_deref(), None | Some("*"))
}

fn pattern_matches(rule: &PermissionRule, target: &str) -> bool {
    let normalized_target = target.replace('\\', "/");
    let normalized_pattern = rule.pattern.as_deref().unwrap_or("*").replace('\\', "/");
    GlobBuilder::new(&normalized_pattern)
        .case_insensitive(cfg!(windows))
        .build()
        .map(|glob| glob.compile_matcher().is_match(&normalized_target))
        .unwrap_or(false)
}

fn validate_glob(pattern: &str) -> Result<()> {
    GlobBuilder::new(pattern).build().map(|_| ()).map_err(|_| {
        Error::InvalidInput("Enter a valid glob pattern (e.g. git status* or src/**).")
    })
}

fn clean_optional(value: Option<String>, max_len: usize) -> Result<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_len || trimmed.chars().any(char::is_control) {
        return Err(Error::InvalidInput(
            "Pattern or note is too long or invalid.",
        ));
    }
    Ok(Some(trimmed.to_owned()))
}

fn validate_scope(data: &super::store::Data, scope: PermissionScope) -> Result<()> {
    match scope {
        PermissionScope::Global => Ok(()),
        PermissionScope::Workspace { workspace_id } => {
            data.workspaces.get(workspace_id)?;
            Ok(())
        }
        PermissionScope::Session { session_id } => {
            let session = data
                .sessions
                .get(session_id)
                .ok_or(Error::NotFound("Session not found."))?;
            if session.workspace_id.is_none() {
                return Err(Error::InvalidInput(
                    "Standalone chats do not have workspace tools.",
                ));
            }
            Ok(())
        }
    }
}

fn level_mut(state: &mut PermissionState, scope: PermissionScope) -> &mut PolicyLevel {
    match scope {
        PermissionScope::Global => &mut state.global,
        PermissionScope::Workspace { workspace_id } => {
            state.workspaces.entry(workspace_id).or_default()
        }
        PermissionScope::Session { session_id } => state.sessions.entry(session_id).or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        sessions::{self, RuntimeKind},
        tests::TestDirectory,
        workspaces,
    };

    fn cmd(command: &str) -> PermissionRequest {
        PermissionRequest {
            tool: ToolCategory::Command,
            targets: vec![command.into()],
            can_allow: true,
        }
    }

    #[test]
    fn knowledge_edits_follow_review_mode_in_project_and_standalone_chats() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let workspace = workspaces::open(&store, &temp.workspace("knowledge")).unwrap();
        let project = sessions::create(&store, workspace.id, RuntimeKind::Codex, "Project".into(), None).unwrap();
        let standalone = sessions::create_standalone(&store, RuntimeKind::Codex, "Standalone".into(), None).unwrap();
        let request = PermissionRequest {
            tool: ToolCategory::Mcp,
            targets: vec!["mcp:ela:edit_knowledge".into()],
            can_allow: true,
        };
        for (mode, expected) in [(PermissionMode::Ask, Verdict::Ask), (PermissionMode::Auto, Verdict::Allow), (PermissionMode::AllowAll, Verdict::Allow)] {
            set_mode(&store, PermissionScope::Global, Some(mode)).unwrap();
            assert_eq!(evaluate(&store, Some(workspace.id), project.id, &request).unwrap(), expected);
            assert_eq!(evaluate(&store, None, standalone.id, &request).unwrap(), expected);
        }
        add_rule(&store, PermissionScope::Global, RuleAction::Deny, ToolCategory::Mcp, Some("mcp:ela:edit_knowledge".into()), None).unwrap();
        assert_eq!(evaluate(&store, Some(workspace.id), project.id, &request).unwrap(), Verdict::Deny);
        assert_eq!(evaluate(&store, None, standalone.id, &request).unwrap(), Verdict::Deny);
    }

    #[test]
    fn multi_file_changes_require_all_targets_to_be_allowed_and_any_deny_wins() {
        let workspace = Uuid::new_v4();
        let session = Uuid::new_v4();
        let mut state = PermissionState::default();
        state.global.allow.push(PermissionRule {
            id: Uuid::new_v4(),
            tool: ToolCategory::FileWrite,
            pattern: Some("src/**".into()),
            note: None,
        });
        let mut request = PermissionRequest {
            tool: ToolCategory::FileWrite,
            targets: vec!["src/new.txt".into(), "README.md".into()],
            can_allow: true,
        };
        assert_eq!(
            evaluate_state(&state, workspace, session, &request),
            Verdict::Ask
        );
        request.targets[1] = "src/existing.txt".into();
        assert_eq!(
            evaluate_state(&state, workspace, session, &request),
            Verdict::Allow
        );
        state.global.deny.push(PermissionRule {
            id: Uuid::new_v4(),
            tool: ToolCategory::FileWrite,
            pattern: Some("src/existing.txt".into()),
            note: None,
        });
        assert_eq!(
            evaluate_state(&state, workspace, session, &request),
            Verdict::Deny
        );
    }

    #[test]
    fn three_tier_inheritance_and_rule_precedence_work_end_to_end() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let ws = workspaces::open(&store, &temp.workspace("proj")).unwrap();
        let session =
            sessions::create(&store, ws.id, RuntimeKind::Codex, "Chat".into(), None).unwrap();

        // Default Global mode is Ask.
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("git status")).unwrap(),
            Verdict::Ask
        );

        // Add a Global always-allow rule for `git status*`.
        add_rule(
            &store,
            PermissionScope::Global,
            RuleAction::Allow,
            ToolCategory::Command,
            Some("git status*".into()),
            Some("Safe git inspection".into()),
        )
        .unwrap();
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("git status -s")).unwrap(),
            Verdict::Allow
        );
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("npm test")).unwrap(),
            Verdict::Ask
        );

        // Workspace sets AllowAll -> inherits to Session, auto-approves safe commands.
        set_mode(
            &store,
            PermissionScope::Workspace {
                workspace_id: ws.id,
            },
            Some(PermissionMode::AllowAll),
        )
        .unwrap();
        assert_eq!(
            get(
                &store,
                PermissionScope::Session {
                    session_id: session.id
                }
            )
            .unwrap()
            .effective_mode,
            PermissionMode::AllowAll
        );
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("npm test")).unwrap(),
            Verdict::Allow
        );

        // Global Deny rule overrides Workspace AllowAll and Global Allow!
        add_rule(
            &store,
            PermissionScope::Global,
            RuleAction::Deny,
            ToolCategory::Command,
            Some("rm -rf *".into()),
            None,
        )
        .unwrap();
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("rm -rf /tmp/foo")).unwrap(),
            Verdict::Deny
        );

        // Session overrides Workspace AllowAll back to Ask.
        set_mode(
            &store,
            PermissionScope::Session {
                session_id: session.id,
            },
            Some(PermissionMode::Ask),
        )
        .unwrap();
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("npm test")).unwrap(),
            Verdict::Ask
        );
        // Saved Global Allow rule still applies in Ask mode.
        assert_eq!(
            evaluate(&store, Some(ws.id), session.id, &cmd("git status")).unwrap(),
            Verdict::Allow
        );

        // Out-of-scope (`can_allow: false`) is never auto-approved even under AllowAll.
        set_mode(
            &store,
            PermissionScope::Session {
                session_id: session.id,
            },
            Some(PermissionMode::AllowAll),
        )
        .unwrap();
        assert_eq!(
            evaluate(
                &store,
                Some(ws.id),
                session.id,
                &PermissionRequest {
                    tool: ToolCategory::Command,
                    targets: vec!["git status".into()],
                    can_allow: false,
                }
            )
            .unwrap(),
            Verdict::Ask
        );

        // Reloading store persists rules and modes.
        let reloaded = temp.store();
        let view = get(&reloaded, PermissionScope::Global).unwrap();
        assert_eq!(view.policy.allow.len(), 1);
        assert_eq!(view.policy.deny.len(), 1);
        let rule_id = view.policy.allow[0].id;
        let updated = remove_rule(&reloaded, PermissionScope::Global, rule_id).unwrap();
        assert!(updated.policy.allow.is_empty());
    }

    #[test]
    fn standalone_tool_requests_are_denied_even_when_global_allows_tools() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let session =
            sessions::create_standalone(&store, RuntimeKind::Codex, "No project".into(), None)
                .unwrap();
        set_mode(
            &store,
            PermissionScope::Global,
            Some(PermissionMode::AllowAll),
        )
        .unwrap();

        assert_eq!(
            get(
                &store,
                PermissionScope::Session {
                    session_id: session.id,
                },
            )
            .unwrap()
            .effective_mode,
            PermissionMode::Ask
        );
        assert_eq!(
            evaluate(&store, None, session.id, &cmd("git status")).unwrap(),
            Verdict::Deny
        );
        assert!(
            set_mode(
                &store,
                PermissionScope::Session {
                    session_id: session.id,
                },
                Some(PermissionMode::AllowAll),
            )
            .is_err()
        );
    }

    #[test]
    fn standalone_mcp_uses_global_rules_but_never_inherits_allow_all() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let session = sessions::create_standalone(&store, RuntimeKind::Codex, "MCP".into(), None).unwrap();
        set_mode(&store, PermissionScope::Global, Some(PermissionMode::AllowAll)).unwrap();
        let request = PermissionRequest { tool: ToolCategory::Mcp,
            targets: vec!["mcp:fixture:echo".into()], can_allow: true };
        assert_eq!(evaluate(&store, None, session.id, &request).unwrap(), Verdict::Ask);
        store.update(|data| {
            data.permissions.global.allow.push(PermissionRule { id: Uuid::new_v4(),
                tool: ToolCategory::Mcp, pattern: Some("mcp:fixture:*".into()), note: None });
            Ok(())
        }).unwrap();
        assert_eq!(evaluate(&store, None, session.id, &request).unwrap(), Verdict::Allow);
        assert_eq!(evaluate(&store, None, session.id, &cmd("anything")).unwrap(), Verdict::Deny);
        store.update(|data| {
            data.permissions.global.deny.push(PermissionRule { id: Uuid::new_v4(),
                tool: ToolCategory::Mcp, pattern: Some("*".into()), note: None });
            Ok(())
        }).unwrap();
        assert_eq!(evaluate(&store, None, session.id, &request).unwrap(), Verdict::Deny);
    }
}
