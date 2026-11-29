# Ela

Ela is a local-first, AI-driven desktop IDE. The goal is to understand a codebase and help you plan, edit, run, and verify work while keeping you in control of file access, model calls, and processes.

Ela uses a Tauri 2 desktop shell with a React 19 and TypeScript frontend and a Rust backend. The typed backend commands are available while the app view is empty.

## Development

Requirements: Node.js, pnpm, and the Rust toolchain required by Tauri.

```powershell
corepack pnpm install
corepack pnpm tauri dev
```

Useful checks:

```powershell
corepack pnpm build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

## Architecture

- `src/` — React interface and Tauri plugin APIs.
- `src-tauri/src/backend/` — workspace, agent, session, memory, provider, file, Git, terminal, and language-server services.
- `src/lib/backend/` — typed frontend calls and streamed events.
- `src-tauri/capabilities/` — explicit frontend permissions. Add permissions narrowly as features need them.
- `ISA.md` — product direction, criteria, and verification probes.

## Runtime dependencies

- Put Git and ripgrep (`rg`) on PATH for repository status, diffs, file discovery, and search.
- Put `codex` on PATH for Codex App Server, `claude-agent-acp` for Claude, or `opencode` for OpenCode. Authenticate in the corresponding runtime. Ela persists session IDs and transcripts locally. Each runtime handles its own model and account configuration.
- The interactive terminal uses Node.js and [Microsoft node-pty](https://github.com/microsoft/node-pty). For a source build, Ela detects the module under this project's `node_modules`. With a separately installed module, set `ELA_NODE_PTY_PATH` to its absolute module directory before starting Ela.
- Install the language server for each language you use. Ela looks for `rust-analyzer`, `typescript-language-server`, `pyright-langserver`, `clangd`, and `gopls` on PATH.

## Provider profiles and memory

OpenCode 2 supplies the provider engine and catalog. Use `listProviderModels(workspaceId)` to load models available to the configured OpenCode runtime. Save an OpenCode catalog profile with a full `provider/model` ID and pass the profile ID to `createSession`. Ela reselects that model on resume. Codex and Claude sessions use their own runtime sign-in and configuration.

OpenCode can use its configured account for catalog models. An Ela vault key uses a temporary loopback relay with Node.js. The relay forwards requests to the profile's fixed endpoint and keeps the actual key in the credential relay process. Generic catalog profiles need an explicit base URL to use an Ela vault key.

Use `viewMemoryGraphs(workspaceId)` to load the global graph and the selected project's graph. Apply batches of node and relationship edits with `applyMemoryGraphEdits` and the graph's current revision. Relationships connect nodes within the same graph. Legacy saved text appears as an imported note with its original revision.

Use `searchMemoryGraph` to find matching nodes and adjacent relationships. Prompts can include either graph through `includeGlobalMemory` and `includeWorkspaceMemory`. Ela ranks title and content matches, follows one hop of relationships, and sends a bounded graph excerpt with the prompt.

The Rust suite uses temporary repositories and deterministic agent, language-server, and terminal fixtures. The Windows terminal smoke test also runs against the installed native PTY module.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml native_terminal_returns_powershell_output_after_resize -- --ignored
```
