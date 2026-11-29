---
task: "Build Ela, a local-first AI-driven desktop IDE"
slug: ela-ide
phase: climbing
progress: 0/4
started: 2026-11-29T19:10:00+01:00
updated: 2026-11-29T19:10:00+01:00
---

## Ideal State

### L3 · One sentence

Ela is a private, fast desktop IDE that understands each codebase and helps you plan, edit, run, and verify work with controllable AI assistance.

### L2 · Summary

Ela provides a dependable local-first path from opening a repository to reviewing changes, with clear human control over AI edits and process execution.

- Open workspaces and understand their files while respecting ignore rules.
- Edit code with language services, symbols, and integrated terminals.
- Use model APIs with credentials protected by the operating system and consequential actions under human control.
- Keep sessions and history local, with Git status and diffs available.

### L1 · Full articulation

Ela is a desktop IDE whose central capability is understanding a selected codebase well enough to help with real development work. It should make the path from opening a repository to understanding, changing, running, and reviewing code feel coherent. Language services, code structure, search, Git, and terminals provide the working context; AI assistance uses that context to help plan and carry out tasks. The application is local-first: project contents and session history remain on the device unless a feature explicitly needs an external service and the principal initiates that use. The principal retains clear control over edits, process execution, commits, and model requests. The system should stay responsive, explain failures, and make its permissions and actions legible.

## Context

The repository began as a Tauri 2 + React + TypeScript starter. The principal approved the direction above and chose a staged rollout of the proposed Rust and Tauri stack. The first slice establishes the desktop shell, workspace folder selection, asynchronous runtime, and logging. Code traversal/indexing, language servers, Git, terminal sessions, model providers, local history, and keychain integration remain future slices.

## Criteria

- [ ] ISC-1: The app opens a user-selected folder as its displayed workspace.
- [ ] ISC-2: Frontend capabilities grant only the dialog permission needed by this slice.
- [ ] ISC-3: The Rust application initializes structured logging and registers its dialog plugin.
- [ ] ISC-4: Anti: Project files and credentials are never sent or persisted without explicit user action.

### Backend foundation

- Register, select, rename, and archive workspaces by canonical folder path. Reopening a known path restores its workspace ID and memory after restart.
- Store separate global and workspace memory graphs. Reject stale revisions without overwriting newer edits.
- Store provider profiles and the selected provider locally. Keep API keys in the OS credential vault and expose only key presence to the UI.
- Exercise the Rust services against temporary app data and a fake credential vault, and type-check the Tauri frontend bridge.

### Agent and IDE services

- Start or resume a workspace-bound agent session and stream its updates. Exercise prompt completion, cancellation, approval and rejection against deterministic protocol fixtures.
- Keep session metadata and message history local. Reopen the store and verify workspace isolation and transcript recovery.
- Exercise workspace file reads and writes, search, change notifications, Git status and diffs using temporary workspaces. Verify file APIs reject paths that escape the workspace and stale edits.
- Exercise terminal I/O and language-server lifecycle through their protocol boundaries. Check Windows runtime availability separately from fixture coverage.
- Keep each service independently callable through typed Tauri commands while the rendered view remains empty.

### Provider sessions and memory

- Bind a saved profile to an OpenCode session and reselect its provider and model on resume. Test catalog entries, process-scoped credentials, and local settings for secret leakage.
- Return the global and selected project graphs in one local read. Validate node and relationship edits together. Test scope isolation, migration of saved notes, and graph retrieval when a prompt includes memory.

### Backend completion

- Probe installed runtimes through their real protocol handshake. Provide app-local setup and interactive sign-in commands for the supported runtimes.
- Rename, archive, restore, search, and delete local sessions. Verify that an active turn cannot race an archive or deletion.
- Stage, unstage, commit, and manage local branches and worktrees through Git. Verify repository state changes in disposable repositories.

## Test Strategy

| isc | type | check | threshold | tool | anchors_to |
|---|---|---|---|---|---|
| ISC-1 | manual | Select a folder in the desktop app and confirm its path is displayed. | selected path shown | Tauri desktop app | literal |
| ISC-2 | bash | Inspect the default capability and confirm it grants `dialog:allow-open` without filesystem or shell permissions. | only dialog added | `Get-Content src-tauri/capabilities/default.json` | derived: local-first control |
| ISC-3 | bash | Check the Rust crate and verify logging/dialog dependencies and plugin registration compile. | exit 0 | `cargo check --manifest-path src-tauri/Cargo.toml` | literal |
| ISC-4 | manual | Confirm the workspace picker only returns a path and no network or persistence action occurs. | no transfer or persistence | inspect the workspace-selection flow | derived: private local-first behavior |
