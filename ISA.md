---
task: "Build Ela, a local-first AI-driven desktop IDE"
slug: ela-ide
phase: climbing
progress: 0/8
started: 2026-11-29T19:10:00+01:00
updated: 2026-11-30T12:00:00+01:00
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
- [ ] ISC-5: The Knowledge section shows the global graph and a separate graph for each registered workspace; removing project knowledge never removes the workspace, and global knowledge cannot be removed.
- [ ] ISC-6: Knowledge graphs can be explored and edited as nodes and labeled relationships, with edits applied against the graph revision and stale edits rejected.
- [ ] ISC-7: Chat can use the enabled global and project graph context; AI-generated graph changes are shown for approval and are not persisted until approved.
- [ ] ISC-8: Chats can be started without a project, searched and managed separately, and moved between no-project and project scopes without carrying workspace permissions or restoring files into the wrong workspace.
- [ ] ISC-9: Switching chat scope preserves the composer dimensions and draft text while the project details and selected-scope label transition smoothly; reduced-motion preferences are respected.
- [ ] ISC-10: New chats start without canned memory-review text, and memory guidance uses the runtime's system-instruction channel where supported rather than being appended to the user's prompt.
- [ ] ISC-11: The project-only `/init` command researches the selected workspace and proposes project knowledge for review; it is unavailable in standalone chats and never edits project files or saves graph changes automatically.
- [ ] ISC-12: Slash-command icons use the interface accent color while remaining legible in selected and unselected menu states.
- [ ] ISC-13: User-selected text files and PDFs can be attached to a chat and are sent as bounded, per-turn untrusted context; PDF text is extracted locally, while unsupported, scanned, or sensitive files are rejected explicitly.
- [ ] ISC-14: The composer exposes the selected model's effort control and carries its value into the agent turn.
- [ ] ISC-15: The composer uses one animated model picker to choose a provider first and then one of that provider's models, respecting reduced-motion preferences.
- [ ] ISC-16: The slash-command header shares a row with the project scope selector; the menu shows at most six items, scrolls to keyboard selection, and filters as the user types.
- [ ] ISC-17: The `/model` command lets the user choose a provider and model in draft or existing chats; provider changes preserve local history and hand the full transcript to the new provider with the next prompt, once. Picker rows match slash-command sizing.
- [ ] ISC-18: The composer stays anchored at the bottom of the chat viewport while new messages and live updates scroll only the conversation pane.
- [ ] ISC-19: Active chats show a reduced-motion-aware red trace that follows the chat icon's own shape in the chat list, plus a working status during tool or plan activity; completed activity in another chat leaves a red unread dot.
- [ ] ISC-20: Returning to a chat with an active turn preserves its tool-call timeline, working/stop state, prevents a duplicate prompt, and refreshes the completed reply when the turn ends.
- [ ] ISC-21: Tool-approval dialogs show the requested action without protocol metadata, keep long content within the viewport, and cannot approve when actionable input is missing.
- [ ] ISC-22: Multi-step turns provide brief user-facing progress updates alongside tool activity without exposing private reasoning; tool details stay expanded and status-specific until the turn finishes, and streamed text and tools remain chronological.
- [ ] ISC-23: The `/effort` command selects an effort level for the current chat prompt, and the setting's provider-specific default is applied to new chats and sent with each turn.
- [ ] ISC-24: Runtime settings save independent default effort levels for each local runtime and API provider, and expose only effort levels supported by the selected source.
- [ ] ISC-25: An empty project chat with no project knowledge offers a one-click initialization action that explains its read-only research and review proposal; it never runs automatically and is hidden when project knowledge exists.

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
| ISC-5 | manual | Open Knowledge with no workspace and with registered workspaces; verify Global remains available, each workspace has its own graph, and clearing project knowledge leaves the workspace intact. | separate scopes; global protected; workspace preserved | Tauri desktop app | literal |
| ISC-6 | manual | Create, edit, search, connect, and remove graph nodes and relationships; verify the graph view reflects the saved revision. | graph and edits stay consistent | Tauri desktop app | literal |
| ISC-7 | protocol | Send a chat prompt with global/project memory enabled, then approve and reject generated graph proposals. | relevant context included; only approved proposals persist | chat protocol fixture and Tauri desktop app | derived: local-first control |
| ISC-8 | protocol | Create a no-project chat, search and reopen it, then move it between standalone and project scopes; verify standalone tool requests are denied and stale checkpoints cannot restore across scopes. | standalone chat works; scope isolation holds | chat protocol fixture and Tauri desktop app | derived: local-first control |
| ISC-9 | manual | Switch between project and no-project chats while typing; verify the composer keeps its size and text, the details panel transitions, and reduced motion disables movement. | stable composer; accessible transition | Tauri desktop app | derived: dependable chat UX |
| ISC-10 | protocol | Start a new no-project chat and send prompts with memory enabled and disabled; verify no canned draft appears and system instructions are separate from user text when the runtime advertises support. | blank draft; no rules in user message | chat protocol fixture and Tauri desktop app | derived: user control |
| ISC-11 | manual | Run `/init` in a project chat and verify it researches project files, offers only a workspace proposal for approval, and does not edit project files; verify it is absent in no-project chats. | project-only proposal; no automatic writes | Tauri desktop app | derived: local-first control |
| ISC-12 | manual | Open the slash-command menu and inspect icons in both selected and unselected states. | icons use the accent color and remain legible | Tauri desktop app | derived: dependable chat UX |
| ISC-13 | protocol | Attach text and PDF files to a chat and verify extracted contents reach the selected runtime as untrusted per-turn context; verify scanned PDFs, unsupported, sensitive, oversized, and excessive attachments are rejected. | local extraction; bounded selected content only | Rust agent tests and Tauri desktop app | derived: local-first control |
| ISC-14 | protocol | Select Low, Medium, and High effort in the composer and verify the selected value reaches the active agent turn. | visible control; selected effort preserved | Chat protocol fixture and Tauri desktop app | derived: controllable AI assistance |
| ISC-15 | manual | Open the single Model picker, switch providers, and choose a model from that provider's list; verify the transition and reduced-motion behavior. | one picker; animated transition; reduced motion respected | Tauri desktop app | derived: dependable chat UX |
| ISC-16 | manual | Open slash commands and verify the Commands label shares the scope-selector row; scroll and navigate more than six results, then type to filter. | one header row; six visible rows; active item stays visible; filtering works | Tauri desktop app | derived: dependable chat UX |
| ISC-17 | protocol | Open `/model`, choose a provider and model without sending; then send a message and verify the previous transcript reaches the new provider once while remaining in local history. Compare picker row heights. | selection does not send; full one-time handoff; local history retained; consistent row sizing | Rust agent fixture and Tauri desktop app | derived: controllable AI assistance |
| ISC-18 | manual | Stream a response long enough to overflow the chat, then send another turn; verify only the conversation pane scrolls and the composer remains at the same viewport position. | composer stays anchored; conversation-only scrolling | Tauri desktop app | derived: dependable chat UX |
| ISC-19 | manual | Start a response, switch to another chat or project, and verify the red trace follows the chat icon's shape while active; after completion verify the trace stops and an unread dot remains. Return to the active chat during tool calls and verify the working status is visible. | icon-shaped activity visible in both contexts; unread dot persists; reduced motion respected | Tauri desktop app | derived: dependable chat UX |
| ISC-20 | manual | Start a response with tool activity, navigate to Knowledge, return to the same chat, and verify its tool timeline and working/stop state remain; try sending another prompt, then let the original turn finish and verify its reply appears. | timeline preserved; no duplicate prompt; active turn cancellable; final history refreshes | Tauri desktop app | derived: dependable chat UX |
| ISC-21 | manual | Trigger a tool approval with long paths and protocol metadata; verify only actionable input is shown, all content fits the dialog without horizontal overflow, and Allow is disabled when the runtime omits actionable input. | no protocol metadata; viewport-bounded dialog; missing action cannot be approved | Tauri desktop app | derived: human control |
| ISC-22 | manual | Run a multi-step prompt through the agent fixture and inspect the system instructions; in the desktop app, verify tool details stay visible until the response ends, status changes from the active tool to response preparation, and any streamed text remains in order without exposing reasoning. | live tool list stays open; status reflects activity; chronological text/tool timeline; no private reasoning | Rust agent fixture and Tauri desktop app | derived: controllable AI assistance |
| ISC-23 | manual | Use `/effort` to choose each available level, then submit a prompt and verify the composer selection and value sent to the agent match. Start a new chat for each provider and verify its saved default appears. | slash selection applies to prompt; provider default initializes new chat; selected value sent | Tauri desktop app and Rust agent fixture | derived: controllable AI assistance |
| ISC-24 | protocol | Save separate effort defaults for two runtimes/providers, reopen the provider store, and verify both values persist; change the selected source and confirm its own supported choices and saved level appear. | independent persisted values; source-specific choices | Rust provider tests and Tauri desktop app | derived: controllable AI assistance |
| ISC-25 | manual | Open an empty project with zero knowledge nodes and verify the welcome offers project initialization, explains its research/proposal behavior, and launches the same `/init` flow; add a node and verify the CTA disappears. | explicit one-click initialization; review before save; hidden for non-empty graph | Tauri desktop app | derived: user control |
