import { invoke } from "@tauri-apps/api/core";

export interface GitChange {
  path: string;
  originalPath: string | null;
  index: string;
  worktree: string;
}

export interface GitDiff {
  text: string;
  truncated: boolean;
}

export type DiffKind = "worktree" | "staged" | "untracked";

export interface GitLineCounts {
  added: number;
  removed: number;
  binary: boolean;
}

export interface GitSummary {
  branch: string;
  changes: (GitChange & { lines: GitLineCounts | null })[];
  added: number;
  removed: number;
  partial: boolean;
}

export function gitSummary(workspaceId: string) {
  return invoke<GitSummary>("git_summary", { workspaceId });
}

export interface GitBranch {
  name: string;
  commit: string;
  current: boolean;
}

export type GitBranchEdit =
  | { type: "create" | "switch" | "delete"; name: string }
  | { type: "rename"; old: string; new: string };

export interface GitWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export function gitStatus(workspaceId: string) {
  return invoke<GitChange[]>("git_status", { workspaceId });
}

export function gitDiff(workspaceId: string, kind: DiffKind, path: string | null = null, originalPath: string | null = null) {
  return invoke<GitDiff>("git_diff", { workspaceId, kind, path, originalPath });
}

export function gitFileContext(workspaceId: string, kind: DiffKind, path: string) {
  return invoke<string | null>("git_file_context", { workspaceId, kind, path });
}

export function setGitStaged(workspaceId: string, paths: string[], staged: boolean) {
  return invoke<GitChange[]>("git_set_staged", { workspaceId, paths, staged });
}

export function commitGitChanges(workspaceId: string, message: string) {
  return invoke<{ id: string }>("git_commit", { workspaceId, message });
}

export function stageAllGitChanges(workspaceId: string) {
  return invoke<void>("git_stage_all", { workspaceId });
}

export function gitCommitContext(workspaceId: string) {
  return invoke<{ scope: "staged" | "working tree"; files: [string, string][]; diff: string; truncated: boolean }>(
    "git_commit_context", { workspaceId },
  );
}

export interface GitPushTarget {
  branch: string;
  remote: string;
  remoteBranch: string;
  hasUpstream: boolean;
  hasCommits?: boolean;
  ahead?: number;
  behind?: number;
}

export function gitPushTarget(workspaceId: string) {
  return invoke<GitPushTarget | null>("git_push_target", { workspaceId });
}

export function pushGitBranch(workspaceId: string, target: GitPushTarget) {
  return invoke<void>("git_push", { workspaceId, target });
}

export function listGitBranches(workspaceId: string) {
  return invoke<GitBranch[]>("git_branches", { workspaceId });
}

export function editGitBranch(workspaceId: string, edit: GitBranchEdit) {
  return invoke<GitBranch[]>("git_edit_branch", { workspaceId, edit });
}

export function listGitWorktrees(workspaceId: string) {
  return invoke<GitWorktree[]>("git_worktrees", { workspaceId });
}

export function createGitWorktree(workspaceId: string, path: string, branch: string, createBranch: boolean) {
  return invoke<GitWorktree>("git_create_worktree", { workspaceId, path, branch, createBranch });
}

export function removeGitWorktree(workspaceId: string, path: string) {
  return invoke<GitWorktree[]>("git_remove_worktree", { workspaceId, path });
}
