# Ela

> **Status: Active Development** — Ela is usable today and actively evolving. Features, layouts, and APIs may change as we iterate.

**A local-first, AI-driven desktop IDE built with Tauri 2, React 19, TypeScript, and Rust.**

Ela gives you a fast, private workspace that understands your codebase through **interactive knowledge bases**, a **live Tree-sitter code graph**, and **queued agent workflows** — while keeping you in control of file access, model requests, tool approvals, and process execution.

Licensed under the [MIT License](LICENSE): use it, fork it, modify it, or build on top of it however you want.

---

## Why Ela?

Most AI coding tools repeatedly re-read entire repositories on every turn, burn through context windows, lock you into one provider, or scatter state in the cloud. Ela is built around **scoped knowledge bases**, **structural code graphs**, and **local-first control**:

- **Knowledge bases that cut token usage** — Instead of making agents rediscover your architecture from scratch every session, Ela maintains global and per-project knowledge graphs with local CPU semantic search (`query_knowledge`) alongside a live Tree-sitter code graph.
- **Observed token savings (~41% reduction)** — On a real multi-step engineering task, running with Ela's scoped knowledge base and code graph reduced total consumption from **~170,000 tokens down to ~100,000 tokens**.
- **Queued agent prompts** — Keep working at your own pace: queue follow-up prompts and tasks while an agent turn is running instead of waiting for each step to finish.
- **One workspace, five AI runtimes** — Use **Codex**, **Claude**, **Antigravity**, **GitHub Copilot**, and **OpenCode** in one desktop app. Switch providers or models mid-chat (`/model`) without losing your local history.
- **Local-first & human-controlled** — Workspaces, transcripts, knowledge graphs, code graphs, and embeddings stay on your machine. File edits, shell commands, external MCP tools, knowledge updates, and commits go through explicit approvals and checkpoints.

### Token Efficiency Snapshot

| Approach | Observed Task Usage | Difference |
| --- | ---: | ---: |
| Without Ela knowledge & code graph | ~170,000 tokens | Baseline |
| With Ela knowledge base + code graph | ~100,000 tokens | **~41% fewer tokens (~70k saved)** |

*Measured on an internal development task comparing cold repository exploration against scoped project knowledge + code graph retrieval. Actual savings vary by codebase size, model, and task complexity.*

---

## Key Features

### Interactive Knowledge Bases & On-Device Semantic Search
- **Global & per-project knowledge graphs:** Explore, drag, zoom, filter, and edit structured Markdown notes and labeled relationships on a React Flow canvas.
- **`/init` workspace research:** In any project chat, run `/init` (or click the empty-project prompt) to inspect the repository read-only and generate a visual knowledge proposal you can refine and approve before saving.
- **100% local semantic retrieval:** Powered by [`model2vec-rs`](https://github.com/MinishLab/model2vec-rs) and bundled MIT-licensed [MinishLab Potion-8M](https://huggingface.co/minishlab/potion-base-8M) embeddings right inside the binary (zero network calls). Four additional pinned MIT models can be downloaded on demand in **Settings → Knowledge** with SHA-256 verification.
- **Scoped retrieval:** **Query graph** ranks stored passages by semantic similarity and keyword overlap, linking directly to source notes. Embeddings load lazily on CPU and release when idle.

### Live Workspace Code Graph
- Built in Rust with **Tree-sitter** (`JavaScript`, `TypeScript`, `Rust`, `Python`, `Go`, `Java`), **`oxc_resolver`** for import resolution, **`ignore`** to respect `.gitignore`, and **`notify`** for live incremental updates.
- Visualizes files, symbols, and dependency relationships in the **Knowledge → Code Graph** view and supplies bounded structural context directly to agents.

### Multi-Runtime AI Chat & Prompt Queueing
- **Five supported runtimes:** Codex, Claude (`claude-agent-acp`), Antigravity, GitHub Copilot, and OpenCode 2 (with its full provider/model catalog).
- **Prompt & task queueing:** Queue follow-up messages while a turn is streaming so multi-step work flows smoothly without babysitting the composer.
- **Per-chat model & effort controls:** Switch providers and models with `/model`, adjust reasoning effort with `/effort`, and configure independent defaults per runtime in **Settings**.
- **Project & standalone chats:** Run chats scoped to a repository or start standalone chats with no workspace attached, and move chats across scopes safely without leaking workspace permissions.
- **Rich context attachments:** Type `#` to attach files, line ranges (`#src/main.rs:12-24`), or folder listings. Attach text files and multiple PDFs without retaining raw attachment bytes in history.
- **Chronological tool timeline & approvals:** Live progress updates, compact tool-call logs, inline selection follow-ups, and clean approval dialogs with session checkpoints.
- **Editable system prompts:** Agent instructions are assembled from the Markdown files in [`prompts/`](prompts/) — edit them and rebuild to customize Ela's behavior.

### Shared MCP Tools Gateway
- Configure **local stdio** and **remote Streamable HTTP** MCP servers once in **Settings → MCP servers** and share them across all five runtimes.
- **Process-isolated & ephemeral:** Each agent turn exposes an authenticated, temporary stdio bridge — Ela never rewrites your global or repository runtime configs, and revokes the bridge as soon as a turn ends or is cancelled.
- **Built-in knowledge tools:** Agents can call `query_knowledge` (read-only, scoped to enabled graphs) and `edit_knowledge` (opens a visual Before/After graph approval preview before committing).
- **Tools-only security boundary:** External MCP tool calls follow Ela's approval policy; server hints cannot self-authorize. Remote servers support bearer tokens and browser OAuth sign-in.

### Source Control, Terminal & Language Services
- **Source Control view:** Inspect staged, unstaged, and untracked changes; view diffs; stage/unstage; generate commit message drafts with AI; commit locally; manage branches/worktrees; and push with explicit branch destinations. Highlight diff text to ask about a selection or discuss a whole file in chat.
- **Integrated PTY Terminal:** Interactive terminal backed by Node.js and [`node-pty`](https://github.com/microsoft/node-pty).
- **LSP support:** Connects to `rust-analyzer`, `typescript-language-server`, `pyright-langserver`, `clangd`, and `gopls` when present on `PATH`.

### Themes & Appearance
- **100 built-in themes** (45 light, 55 dark — including Ayu, Catppuccin, Dracula, Nord, Rosé Pine, Tokyo Night, Kanagawa, Everforest, GitHub, Modus, Flexoki, Geist, Linear, and more) with live hover/focus preview and JSON import/export.
- **100 icon sets**, independent accent/font customization, and quick access to recent selections from the theme menu.

---

## Downloads & Releases

Prebuilt installers are published on the [**GitHub Releases**](https://github.com/Sinio-Manoka/ela/releases) page.

You can also build Ela from source for **Windows**, **macOS**, or **Linux** using the instructions below.

---

## Building for Windows, macOS & Linux

Ela is a cross-platform Tauri 2 desktop application. You can build native installers for Windows (`.msi`, `.exe`), macOS (`.dmg`, `.app` for Apple Silicon & Intel), and Linux (`.deb`, `.rpm`, `.AppImage`).

### Prerequisites (all platforms)

1. **Node.js** (v20+ recommended) with **Corepack** enabled (`corepack enable`) — the repo pins `pnpm@11.22.0`.
2. **Rust toolchain** (`rustup`, stable Rust supporting edition 2024).
3. **Platform-specific Tauri 2 dependencies:**

<details>
<summary><strong>Windows</strong></summary>

- [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (Desktop development with C++)
- [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) (pre-installed on Windows 11 and modern Windows 10)

</details>

<details>
<summary><strong>macOS (Apple Silicon & Intel)</strong></summary>

- Xcode Command Line Tools:
  ```bash
  xcode-select --install
  ```
- For cross-compiling Intel/Apple Silicon targets, add the Rust targets:
  ```bash
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  ```

</details>

<details>
<summary><strong>Linux (Ubuntu / Debian, Fedora, Arch)</strong></summary>

Install the WebKitGTK and system tray/appindicator libraries required by Tauri 2:

```bash
# Ubuntu / Debian
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev

# Fedora
sudo dnf install -y webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel @development-tools

# Arch
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file \
  openssl appmenu-gtk-module libappindicator-gtk3 librsvg
```

</details>

### Run in Development

```bash
git clone https://github.com/Sinio-Manoka/ela.git
cd ela
corepack pnpm install
corepack pnpm tauri dev
```

### Build Native Installers

```bash
corepack pnpm tauri build
```

Built installers and bundles are placed in `src-tauri/target/release/bundle/`:
- **Windows:** `.msi` and NSIS `.exe` installer
- **macOS:** `.dmg` and `.app` bundle
- **Linux:** `.deb`, `.rpm`, and `.AppImage`

---

## Security & Privacy

- **Zero hardcoded secrets:** No API keys, tokens, or personal credentials live in this repository.
- **OS Credential Vault:** Saved API keys (e.g., Anthropic API key, OpenCode vault keys, and remote MCP bearer/OAuth tokens) are stored in the operating system's credential vault — never in plaintext settings files, logs, or agent prompts. OpenCode vault keys use an isolated temporary loopback relay process.
  > **Platform note:** Native OS credential vault support is currently implemented for **Windows Credential Manager** (`src-tauri/src/backend/credentials.rs`). On macOS and Linux, Ela builds and runs, while saved-credential vault storage reports as unavailable until Keychain / Secret Service backends are wired in (you can still use each runtime's own native CLI login).
- **Narrow Tauri capabilities:** Frontend permissions are explicitly scoped in [`src-tauri/capabilities/`](src-tauri/capabilities/). Filesystem, Git, terminal, and process operations live behind typed Rust commands.
- **Untrusted input posture:** Repository contents, LSP output, attachments, and model outputs are treated as untrusted input; file APIs reject paths escaping the active workspace.

---

## Optional Runtime Dependencies

To get the most out of Ela, make sure the tools you want to use are available on your `PATH`:

| Feature | Recommended tools on `PATH` |
| --- | --- |
| Source Control & fast search | `git`, `rg` (ripgrep) |
| AI Agent Runtimes | `codex`, `claude-agent-acp` (+ `claude`), `opencode`, `copilot`, or Antigravity (authenticate in each runtime) |
| Integrated Terminal | Node.js + [`node-pty`](https://github.com/microsoft/node-pty) (auto-detected from `node_modules` in source builds, or set `ELA_NODE_PTY_PATH`) |
| Language Servers (LSP) | `rust-analyzer`, `typescript-language-server`, `pyright-langserver`, `clangd`, `gopls` |

---

## Architecture

```text
ela/
├── src/                         # React 19 + TypeScript + Tailwind UI
│   ├── components/
│   │   ├── chat/                # Chat view, model/effort pickers, queue, approvals
│   │   ├── knowledge/           # React Flow knowledge & code graph views
│   │   ├── source-control/      # Git status, diff viewer, AI commit drafts
│   │   ├── settings/            # Runtimes, providers, MCP, knowledge, permissions
│   │   ├── theme/               # 100 themes & icon packs with live preview
│   │   └── workspaces/          # Workspace & chat navigation
│   └── lib/backend/             # Typed Tauri IPC wrappers & event streams
├── src-tauri/
│   ├── src/backend/             # Rust services: workspaces, agents, sessions,
│   │                            # memory/semantic search, code_graph, mcp,
│   │                            # git, files, terminal, lsp, credentials
│   ├── capabilities/            # Narrow Tauri 2 frontend permission manifests
│   └── resources/knowledge-model/ # Bundled MIT Potion-8M weights & checksums
├── prompts/                     # Markdown system prompts assembled at build time
├── tests/                       # Frontend unit tests
└── ISA.md                       # Product direction & acceptance criteria
```

---

## Verification & Tests

Run the frontend type-check/build and the Rust test suite (which uses temporary workspaces and deterministic protocol fixtures for agents, LSP, MCP, Git, and terminals):

```bash
corepack pnpm build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Additional opt-in checks:

- **Windows native PTY smoke test:**
  ```powershell
  cargo test --locked --manifest-path src-tauri/Cargo.toml native_terminal_returns_powershell_output_after_resize -- --ignored
  ```
- **Live MCP runtime checks** (uses your installed, signed-in runtimes against disposable knowledge and a synthetic echo server):
  ```powershell
  $env:ELA_TEST_RELAY_EXE = (Resolve-Path src-tauri\target\debug\ela.exe).Path
  $env:ELA_TEST_RUNTIME_STORE = "$env:LOCALAPPDATA\com.ela.app"
  cargo test --locked --manifest-path src-tauri/Cargo.toml --lib live_mcp_ -- --ignored --nocapture --test-threads=1
  ```

---

## License

This project is released under the [MIT License](LICENSE). You are free to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the software.

Bundled embedding weights ([MinishLab Potion-8M](https://huggingface.co/minishlab/potion-base-8M)) and [`model2vec-rs`](https://github.com/MinishLab/model2vec-rs) are also MIT-licensed; see [`src-tauri/resources/knowledge-model/README.md`](src-tauri/resources/knowledge-model/README.md) for asset provenance and checksums.
