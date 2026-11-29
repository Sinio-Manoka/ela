import { invoke } from "@tauri-apps/api/core";

export type PermissionMode = "auto" | "ask" | "allowAll";

export type ToolCategory =
  | "any"
  | "command"
  | "fileWrite"
  | "fileRead"
  | "mcp"
  | "web";

export type RuleAction = "allow" | "deny";

export interface PermissionRule {
  id: string;
  tool: ToolCategory;
  pattern?: string;
  note?: string;
}

export interface PolicyLevel {
  mode?: PermissionMode;
  allow: PermissionRule[];
  deny: PermissionRule[];
}

export type PermissionScope =
  | { scope: "global" }
  | { scope: "workspace"; workspaceId: string }
  | { scope: "session"; sessionId: string };

export interface PermissionView {
  scope: PermissionScope;
  policy: PolicyLevel;
  effectiveMode: PermissionMode;
}

export function getPermissions(scope: PermissionScope) {
  return invoke<PermissionView>("get_permissions", { scope });
}

export function setPermissionMode(
  scope: PermissionScope,
  mode: PermissionMode | null,
) {
  return invoke<PermissionView>("set_permission_mode", { scope, mode });
}

export function addPermissionRule(
  scope: PermissionScope,
  action: RuleAction,
  tool: ToolCategory,
  pattern: string | null = null,
  note: string | null = null,
) {
  return invoke<PermissionView>("add_permission_rule", {
    scope,
    action,
    tool,
    pattern,
    note,
  });
}

export function removePermissionRule(scope: PermissionScope, ruleId: string) {
  return invoke<PermissionView>("remove_permission_rule", { scope, ruleId });
}
