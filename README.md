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

## Appearance

The theme menu offers recent themes and icon sets; select either heading to browse and search the full list in Appearance settings. Hover or focus a choice to preview it, then select it to keep it. Selecting a theme restores its own accent and font; you can customize either afterward. Icon sets remain independent. The bundled editor-inspired palettes include Ayu, Catppuccin, Dracula, Nord, and others.

## Provider profiles and memory

OpenCode 2 supplies the provider engine and catalog. Use `listProviderModels(workspaceId)` to load models available to the configured OpenCode runtime. Save an OpenCode catalog profile with a full `provider/model` ID and pass the profile ID to `createSession`. Ela reselects that model on resume. Codex and Claude sessions use their own runtime sign-in and configuration.

OpenCode can use its configured account for catalog models. An Ela vault key uses a temporary loopback relay with Node.js. The relay forwards requests to the profile's fixed endpoint and keeps the actual key in the credential relay process. Generic catalog profiles need an explicit base URL to use an Ela vault key.

Use `viewMemoryGraphs(workspaceId)` to load the global graph and the selected project's graph. Apply batches of node and relationship edits with `applyMemoryGraphEdits` and the graph's current revision. Relationships connect nodes within the same graph. Legacy saved text appears as an imported note with its original revision.

Use `searchMemoryGraph` to find matching nodes and adjacent relationships. Prompts can include either graph through `includeGlobalMemory` and `includeWorkspaceMemory`. Ela ranks title and content matches, follows one hop of relationships, and sends a bounded graph excerpt with the prompt.

Ela assembles its agent instructions from the Markdown files in [prompts/](prompts/). Edit those files and rebuild Ela to change the instructions. Global and project guidance is included only when that scope is enabled for the turn. The maintenance prompt asks agents to update durable knowledge as they work, using the existing edit approval flow.

In a project chat, `/init` researches the workspace read-only and proposes project knowledge for review. Approve the proposal to save it to the project's graph in Knowledge. Initialization also uses personal memory when it is enabled in the chat.

Knowledge uses a locally rendered React Flow canvas: drag nodes, zoom, fit the graph, or select Clean up to recalculate its layout. Node positions are saved locally for each graph. Select a node to highlight its relationships; double-click it (or focus it and press Enter) to read its Markdown details. Edit and delete are available in that popup; there is no manual add action.

Find knowledge filters partial node names as you type. Select **Query graph**, enter a question, and select **Search** to find matching passages by meaning; select a source title to open its note. These are stored extracts, not generated answers. Search ranks passages by semantic similarity and keyword overlap. In **Settings → Knowledge**, you can enable each scope and select a CPU embedding model. MIT-licensed [Potion-8M](https://huggingface.co/minishlab/potion-base-8M) is bundled. Four other pinned MIT models can be downloaded on demand and are verified before installation. Ela loads the selected model when a manual search or agent turn first queries knowledge. It releases the model after the last search or turn using it finishes. Switching models invalidates cached vectors. Asset provenance, checksums, and redistribution notices are in `src-tauri/resources/knowledge-model/`.

## Source Control

Select a project in **Source Control** to review its staged, unstaged, and untracked changes. Stage files and enter a commit message or choose **Generate with AI** for a draft. **Commit** creates a local commit. **Push** shows the branch destination. Highlight text and choose **Ask about selection** to discuss it alongside the diff. **Ask about file** uses the full file from the selected Git view.

Type `#` in a project chat to pick a file or folder. Add a range such as `#src/main.rs:12-24` to attach specific lines. Folder references provide a project-relative file listing. You can also highlight text in a chat message to ask an inline follow-up.

## Shared MCP tools

Open **Settings > MCP servers** to configure tools once for Codex, Claude, Antigravity, Copilot, and OpenCode, including standalone chats. Changes apply on the next agent turn; saving a server does not launch it.

- **Local process:** select an absolute executable path and supply arguments as a JSON string array. On Windows, use an `.exe` such as `node.exe`, with the server script as an argument, rather than a shell command or `.cmd` wrapper. Optional environment entries name variables inherited from Ela's environment; do not put credentials in arguments.
- **Remote server:** supply a Streamable HTTP URL using HTTPS (HTTP is allowed only on loopback). Select **Sign in** for browser OAuth, optionally supplying the server's registered client ID, or save a bearer token. Saved credentials use the Windows credential vault, never the settings file or agent prompt. Other operating systems currently report saved-credential support as unavailable.
- Enable the server, then select **Check connection** to explicitly launch/connect and discover its tools. Sign-out, disable, and removal invalidate cached connections. A misconfigured enabled server blocks tool discovery with an actionable error rather than silently disappearing.

Ela's built-in `query_knowledge` tool retrieves passages and source links from the scopes enabled in Settings and in the current chat. Standalone chats can access global knowledge when enabled. Project chats can also access their own project's graph. Embeddings stay local, and the selected chat model receives passages it retrieves. The `edit_knowledge` tool asks for approval to add, update, or delete a node. An add or update can include labeled relationships to existing notes in the same graph. Ela saves the node and its relationships together at the reviewed graph revision.

Each turn exposes an authenticated, temporary stdio bridge; Ela does not rewrite user or repository runtime configuration. External tools follow Ela's approval policy, and native agent approval prompts remain explicit even when the project's mode is Allow all. Unrecognized standalone file/shell actions stay denied. OpenCode's general JavaScript Code Mode wrapper is disabled so individual MCP calls can be approved instead. Cancelling or ending the turn revokes its bridge.

This is a **tools-only** gateway: MCP resources, prompts, sampling, interactive elicitation, and long-running task workflows are not proxied. Server-provided hints cannot grant approval. Model/tool-schema compatibility, runtime sign-in, and provider availability are separate prerequisites; successful registration alone does not establish successful tool execution.

## Verification

The Rust suite uses temporary repositories and deterministic agent, language-server, MCP, and terminal fixtures. MCP checks cover stdio/HTTP, synthetic OAuth, scope isolation, approval/denial/cancellation, legacy-to-modern result translation, and registration on all five runtimes. The Windows terminal smoke test also runs against the installed native PTY module.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml native_terminal_returns_powershell_output_after_resize -- --ignored
```

Opt-in live MCP tests use installed runtimes and their existing signed-in accounts. They make real model requests using only disposable knowledge and a synthetic echo server. Each must complete both tools on a new and resumed turn, preserve approvals, and echo the exact approved arguments. These tests are not part of the default suite:

```powershell
$env:ELA_TEST_RELAY_EXE = (Resolve-Path src-tauri\target\debug\ela.exe).Path
$env:ELA_TEST_RUNTIME_STORE = "$env:LOCALAPPDATA\com.ela.app"
cargo test --locked --manifest-path src-tauri\Cargo.toml --lib live_mcp_ -- --ignored --nocapture --test-threads=1
```

Build the executable first. To select an advertised model temporarily, set `ELA_TEST_MODEL_CODEX`, `ELA_TEST_MODEL_CLAUDE_AGENT_ACP`, `ELA_TEST_MODEL_AGY`, `ELA_TEST_MODEL_COPILOT`, or `ELA_TEST_MODEL_OPENCODE`; no runtime/account configuration is changed. Authentication and provider failures are reported as failed live tests, not counted as fixture success.
