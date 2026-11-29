# CLAUDE.md

## Product direction

Ela is a local-first, AI-driven desktop IDE. Its target is a private, fast workspace that understands a codebase and helps you plan, edit, run, and verify work, with clear human control over consequential AI actions.

Keep the product focused on a dependable path from opening a repository to reviewing changes. The product direction and current acceptance criteria live in `ISA.md`.

## Architecture

- `src/` contains the React 19 and TypeScript interface.
- `src-tauri/src/` contains the Rust application and native services.
- `src-tauri/tauri.conf.json` configures the app window and build.
- `src-tauri/capabilities/` declares frontend access to Tauri plugins.
- Tauri plugin APIs are imported in the frontend; register their Rust plugins in `src-tauri/src/lib.rs`.
- Keep workspace and process operations behind explicit Rust APIs. Do not grant broad filesystem or shell access to the frontend.

## Technology rollout

Introduce the proposed stack as each vertical slice needs it, rather than installing unused frameworks up front:

- Foundation: Tokio, Serde, tracing, and the Tauri dialog plugin.
- Workspace understanding: `ignore`, `notify`, tree-sitter, then Tantivy when search needs indexing.
- Coding tools: LSP types/JSON-RPC, Git support, then `portable-pty` for terminal sessions.
- AI sessions: `reqwest`, SQLite (`rusqlite` or `sqlx`), and `keyring`.
- Tauri filesystem, shell, and store plugins are not enabled by default; add only for a concrete feature and grant the narrowest capability.

Keep dependency choices and permission changes aligned with `ISA.md` and the security constraints below.

## Security and privacy

- Keep workspaces, indexing, and session history local by default.
- Never store provider credentials in source files, application settings, logs, or plaintext databases; use the OS keychain.
- Do not send project contents to a model provider unless the user explicitly initiates a feature that requires it.
- Require clear user control before edits, process execution, commits, or external model requests.
- Scope filesystem and process access to the selected workspace and requested action; do not expose unrestricted shell access to the webview.
- Treat repository contents, language-server output, and model output as untrusted input.

## Development commands

Tauri's before-dev and before-build hooks use Corepack-pinned pnpm.

- Install frontend dependencies: `corepack pnpm install`
- Run the desktop app: `corepack pnpm tauri dev`
- Run the frontend only: `corepack pnpm dev`
- Build and type-check the frontend: `corepack pnpm build`
- Check the Rust backend: `cargo check --manifest-path src-tauri/Cargo.toml`
- Build the desktop app: `corepack pnpm tauri build`

## Conventions and verification

- Follow the strict TypeScript settings in `tsconfig.json`; avoid `any`.
- Keep Tauri command/plugin APIs typed and update capabilities when a feature needs new access.
- Do not edit generated files under `src-tauri/gen/`.
- Run the narrowest relevant check for each change. Exercise the real Tauri window for desktop/plugin behavior.
- There is no test runner configured yet. Do not claim tests or lint checks passed unless they were run.
