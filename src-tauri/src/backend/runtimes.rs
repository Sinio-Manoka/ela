use std::{
    fs::{self, OpenOptions, TryLockError},
    path::{Path, PathBuf},
    process::Command,
};

use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    agents,
    credentials::{CredentialVault, SystemVault},
    error::{Error, Result},
    process,
    sessions::RuntimeKind,
    store::Store,
    terminal::TerminalLaunch,
};

const KINDS: [RuntimeKind; 5] = [
    RuntimeKind::Codex,
    RuntimeKind::Claude,
    RuntimeKind::Antigravity,
    RuntimeKind::Copilot,
    RuntimeKind::OpenCode,
];

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Source {
    Managed,
    Path,
    LocalInstall,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RuntimeInfo {
    pub kind: RuntimeKind,
    pub executable: &'static str,
    pub available: bool,
    pub source: Option<Source>,
    pub needs_adapter: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RuntimeProbe {
    pub runtime: RuntimeInfo,
    pub protocol: &'static str,
    pub version: Option<String>,
    pub signed_in: Option<bool>,
    pub can_resume: bool,
    pub provider_profiles: bool,
}

pub(super) fn inventory(store: &Store) -> Vec<RuntimeInfo> {
    KINDS.into_iter().map(|kind| info(store, kind)).collect()
}

pub(super) fn models(store: &Store, kind: RuntimeKind) -> Result<Vec<agents::RuntimeModel>> {
    let root = setup_directory(store)?;
    let mut process = command(store, kind, &root)?;
    agents::runtime_models(kind, &root, &mut process)
}

pub(super) fn probe(store: &Store, kind: RuntimeKind) -> Result<RuntimeProbe> {
    let root = setup_directory(store)?;
    let mut process = command(store, kind, &root)?;
    let (capabilities, signed_in) = agents::probe_runtime(kind, &mut process)?;
    let version = version(store, kind, &root).or_else(|| {
        capabilities["agentInfo"]["version"]
            .as_str()
            .map(str::to_owned)
    });
    let signed_in = if kind == RuntimeKind::Claude {
        claude_auth(store, &root)
    } else {
        signed_in
    };
    Ok(RuntimeProbe {
        runtime: info(store, kind),
        protocol: if kind == RuntimeKind::Codex {
            "codexAppServer"
        } else {
            "acpV1"
        },
        provider_profiles: kind == RuntimeKind::OpenCode
            && version.as_deref().is_some_and(open_code_v2),
        can_resume: kind == RuntimeKind::Codex
            || capabilities["agentCapabilities"]["loadSession"] == true
            || capabilities["agentCapabilities"]["sessionCapabilities"]["resume"].is_object(),
        version,
        signed_in,
    })
}

pub(super) fn install(store: &Store, kind: RuntimeKind) -> Result<RuntimeInfo> {
    if kind == RuntimeKind::Antigravity {
        let runtime = info(store, kind);
        return if runtime.available {
            Ok(runtime)
        } else {
            Err(Error::Unavailable(
                "Install the Antigravity CLI from antigravity.google so Ela can find agy.".into(),
            ))
        };
    }
    let root = setup_directory(store)?;
    let destination = root.join(kind.program());
    let lock = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(root.join(format!("{}.lock", kind.program())))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            return Err(Error::Conflict("This runtime is already being installed."));
        }
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    if managed_binary(&destination, kind.program()).is_some() {
        return Ok(info(store, kind));
    }
    if destination.exists() {
        return Err(Error::Conflict(
            "The managed runtime folder already exists without a runnable binary.",
        ));
    }
    let stage = root.join(format!("install-{}-{}", kind.program(), Uuid::new_v4()));
    fs::create_dir(&stage)?;
    let mut temporary = InstallDirectory(Some(stage.clone()));
    fs::write(
        stage.join("package.json"),
        serde_json::to_vec(&package_manifest(kind))?,
    )?;
    let cache = root.join("package-cache");
    fs::create_dir_all(&cache)?;
    let mut bun = process::command("bun", &stage)?;
    bun.args(["install", "--ignore-scripts", "--no-progress"])
        .env("BUN_INSTALL_CACHE_DIR", &cache)
        .env("BUN_TMPDIR", &stage);
    let output = process::output(&mut bun, "Bun", 1024 * 1024)?;
    if output.code != Some(0) || output.truncated {
        return Err(Error::Runtime(
            "Runtime installation failed. Check Bun and access to the package registry.".into(),
        ));
    }
    if kind == RuntimeKind::OpenCode {
        // OpenCode ships platform binaries as optional dependencies. Run only
        // its own launcher setup, after installing with lifecycle scripts disabled.
        let package = stage.join("node_modules").join("@opencode").join("cli");
        let mut bun = process::command("bun", &package)?;
        let output = process::output(bun.args(["run", "postinstall"]), "OpenCode setup", 4096)?;
        if output.code != Some(0) || output.truncated {
            return Err(Error::Runtime(
                "OpenCode could not prepare its platform binary.".into(),
            ));
        }
    }
    managed_binary(&stage, kind.program()).ok_or(Error::Unavailable(
        "The official package did not install a runnable runtime for this platform.".into(),
    ))?;
    // Windows can keep a runtime's executable or working directory open after
    // a shim exits. Publish the package before launching its handshake.
    fs::rename(&stage, &destination)?;
    temporary.0 = Some(destination.clone());
    let binary = managed_binary(&destination, kind.program()).ok_or(Error::Unavailable(
        "The installed runtime binary could not be found.".into(),
    ))?;
    let mut command = process::at(&binary, &root);
    bind_claude_cli(&mut command, kind, claude_cli(store));
    agents::probe_runtime(kind, &mut command)?;
    temporary.0 = None;
    Ok(info(store, kind))
}

pub(super) fn sign_in(store: &Store, kind: RuntimeKind) -> Result<TerminalLaunch> {
    let binary = if kind == RuntimeKind::Claude {
        claude_cli(store)
    } else {
        resolve(store, kind).map(|(path, _)| path)
    }
    .ok_or(Error::Unavailable(
        "Install the runtime before starting sign-in.".into(),
    ))?;
    let args = match kind {
        RuntimeKind::Codex => &["login", "--device-auth"][..],
        RuntimeKind::Claude => &["auth", "login", "--console"],
        RuntimeKind::Copilot => &[],
        RuntimeKind::Antigravity => &["acp", "--login"],
        RuntimeKind::OpenCode => &["auth", "login"],
    };
    TerminalLaunch::new(binary, args)
}

pub(super) fn setup_directory(store: &Store) -> Result<PathBuf> {
    let directory = store.directory().join("runtimes");
    fs::create_dir_all(&directory)?;
    Ok(directory)
}

pub(super) fn command(store: &Store, kind: RuntimeKind, root: &Path) -> Result<Command> {
    let (binary, _) = resolve(store, kind).ok_or_else(|| {
        Error::Unavailable(format!(
            "Install {} in Ela or add it to PATH.",
            kind.program()
        ))
    })?;
    let mut command = process::at(&binary, root);
    bind_claude_cli(&mut command, kind, claude_cli(store));
    if kind == RuntimeKind::Claude {
        bind_claude_key(&mut command)?;
    }
    Ok(command)
}

/// The vault slot for the Anthropic API key Ela passes to Claude Code.
const CLAUDE_KEY: Uuid = Uuid::from_u128(0x656c_6100_c1a0_4e00_8000_0000_0000_0001);

pub(super) fn has_api_key(kind: RuntimeKind) -> Result<bool> {
    if kind != RuntimeKind::Claude {
        return Ok(false);
    }
    SystemVault.has_key(CLAUDE_KEY)
}

pub(super) fn set_api_key(kind: RuntimeKind, key: Option<&str>) -> Result<()> {
    if kind != RuntimeKind::Claude {
        return Err(Error::InvalidInput(
            "Only Claude accepts an API key in Ela.",
        ));
    }
    match key.map(str::trim) {
        Some(key) => {
            if !key.starts_with("sk-ant-")
                || key.len() > 512
                || !key.bytes().all(|byte| byte.is_ascii_graphic())
            {
                return Err(Error::InvalidInput(
                    "Enter an Anthropic API key from console.anthropic.com (it starts with sk-ant-).",
                ));
            }
            SystemVault.store_key(CLAUDE_KEY, key)
        }
        None => SystemVault.remove_key(CLAUDE_KEY),
    }
}

fn bind_claude_key(command: &mut Command) -> Result<()> {
    if let Some(key) = SystemVault.load_key(CLAUDE_KEY)? {
        command.env("ANTHROPIC_API_KEY", key);
    }
    Ok(())
}

fn info(store: &Store, kind: RuntimeKind) -> RuntimeInfo {
    let source = resolve(store, kind).map(|(_, source)| source);
    RuntimeInfo {
        kind,
        executable: kind.program(),
        available: source.is_some(),
        source,
        needs_adapter: kind == RuntimeKind::Claude
            && source.is_none()
            && claude_cli(store).is_some(),
    }
}

fn resolve(store: &Store, kind: RuntimeKind) -> Option<(PathBuf, Source)> {
    managed_binary(
        &store.directory().join("runtimes").join(kind.program()),
        kind.program(),
    )
    .map(|path| (path, Source::Managed))
    .or_else(|| {
        (kind == RuntimeKind::OpenCode)
            .then(|| process::executable("opencode2"))
            .flatten()
            .map(|path| (path, Source::Path))
    })
    .or_else(|| process::executable(kind.program()).map(|path| (path, Source::Path)))
    .or_else(|| {
        let path = match kind {
            RuntimeKind::Antigravity => antigravity_install(),
            RuntimeKind::OpenCode => {
                let home = std::env::home_dir()?;
                [
                    home.join(".opencode").join("bin"),
                    home.join(".bun").join("bin"),
                ]
                .iter()
                .find_map(|path| process::executable_in(path, "opencode"))
            }
            _ => None,
        };
        path.map(|path| (path, Source::LocalInstall))
    })
}

fn antigravity_install() -> Option<PathBuf> {
    #[cfg(windows)]
    let directory = PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
        .join("agy")
        .join("bin");
    #[cfg(unix)]
    let directory = std::env::home_dir()?.join(".local").join("bin");
    directory
        .is_absolute()
        .then(|| process::executable_in(&directory, "agy"))
        .flatten()
}

fn managed_binary(directory: &Path, program: &str) -> Option<PathBuf> {
    if program == RuntimeKind::OpenCode.program() {
        let bin = directory
            .join("node_modules")
            .join("@opencode")
            .join("cli")
            .join("bin");
        if let Some(binary) = process::executable_in(&bin, program) {
            return Some(binary);
        }
    }
    process::executable_in(&directory.join("node_modules").join(".bin"), program)
}

fn claude_cli(store: &Store) -> Option<PathBuf> {
    process::executable("claude")
        .or_else(|| {
            process::executable_in(&std::env::home_dir()?.join(".local").join("bin"), "claude")
        })
        .or_else(|| {
            managed_binary(
                &store
                    .directory()
                    .join("runtimes")
                    .join(RuntimeKind::Claude.program()),
                "claude",
            )
        })
}

fn bind_claude_cli(command: &mut Command, kind: RuntimeKind, claude: Option<PathBuf>) {
    if kind == RuntimeKind::Claude
        && let Some(claude) = claude
    {
        command.env("CLAUDE_CODE_EXECUTABLE", claude);
    }
}

fn claude_auth(store: &Store, root: &Path) -> Option<bool> {
    let cli = claude_cli(store)?;
    let mut command = process::at(&cli, root);
    bind_claude_key(&mut command).ok()?;
    let output =
        process::output(command.args(["auth", "status"]), "Claude Code", 32 * 1024).ok()?;
    if output.truncated || !matches!(output.code, Some(0 | 1)) {
        return None;
    }
    let status: Value = serde_json::from_slice(&output.bytes).ok()?;
    match status["authMethod"].as_str()? {
        // Third-party apps may use a claude.ai login only on an Enterprise plan;
        // the adapter's --hide-claude-auth guard refuses every other plan.
        "claude.ai" => Some(
            status["loggedIn"] == true
                && status["subscriptionType"]
                    .as_str()
                    .is_some_and(|plan| plan.trim().eq_ignore_ascii_case("enterprise")),
        ),
        "none" | "oauth_token" => Some(false),
        "api_key" | "api_key_helper" | "third_party" => status["loggedIn"].as_bool(),
        _ => None,
    }
}

fn version(store: &Store, kind: RuntimeKind, root: &Path) -> Option<String> {
    let mut command = command(store, kind, root).ok()?;
    let output = process::output(command.arg("--version"), "Agent runtime", 4096).ok()?;
    if output.code != Some(0) || output.truncated {
        return None;
    }
    let stdout = std::str::from_utf8(&output.bytes).ok()?;
    stdout
        .lines()
        .find_map(|line| {
            line.split_whitespace().find(|token| {
                token
                    .trim_start_matches('v')
                    .split_once('.')
                    .is_some_and(|(major, minor)| {
                        major.parse::<u32>().is_ok()
                            && minor.as_bytes().first().is_some_and(u8::is_ascii_digit)
                    })
            })
        })
        .map(str::to_owned)
}

fn open_code_v2(version: &str) -> bool {
    version
        .trim_start_matches('v')
        .split_once('.')
        .is_some_and(|(major, _)| major.parse::<u32>().is_ok_and(|major| major >= 2))
}

fn package_manifest(kind: RuntimeKind) -> Value {
    let packages = match kind {
        RuntimeKind::Codex => json!({"@openai/codex":"latest"}),
        RuntimeKind::Claude => {
            json!({"@agentclientprotocol/claude-agent-acp":"latest","@anthropic-ai/claude-code":"latest"})
        }
        RuntimeKind::OpenCode => json!({"@opencode/cli":"^2.0.0"}),
        RuntimeKind::Copilot => json!({"@github/copilot":"latest"}),
        RuntimeKind::Antigravity => unreachable!("Antigravity uses Google's native installer"),
    };
    json!({"name":"ela-managed-runtime","private":true,"dependencies":packages})
}

struct InstallDirectory(Option<PathBuf>);

impl Drop for InstallDirectory {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::tests::TestDirectory;

    #[test]
    #[ignore = "downloads the official runtime packages"]
    fn installs_and_probes_managed_runtimes() {
        let temp = TestDirectory::new();
        let claude = temp.store();
        assert!(install(&claude, RuntimeKind::Claude).unwrap().available);
        assert!(!models(&claude, RuntimeKind::Claude).unwrap().is_empty());

        let opencode = temp.store();
        assert!(install(&opencode, RuntimeKind::OpenCode).unwrap().available);
        assert!(!agents::catalog(&opencode, &temp.0).unwrap().is_empty());
    }

    #[test]
    fn claude_api_keys_must_look_like_anthropic_keys() {
        for key in ["", "sk-proj-abc", "sk-ant-has space", "sk-ant-\u{e9}"] {
            assert!(set_api_key(RuntimeKind::Claude, Some(key)).is_err());
        }
        assert!(set_api_key(RuntimeKind::Codex, None).is_err());
    }

    #[test]
    #[ignore = "requires GitHub Copilot CLI on PATH"]
    fn installed_copilot_completes_the_acp_handshake() {
        check_installed_acp(RuntimeKind::Copilot);
    }

    #[test]
    #[ignore = "requires the native Antigravity CLI"]
    fn installed_antigravity_completes_the_acp_handshake() {
        check_installed_acp(RuntimeKind::Antigravity);
    }

    fn check_installed_acp(kind: RuntimeKind) {
        let directory = TestDirectory::new();
        let store = directory.store();
        let runtime = probe(&store, kind)
            .unwrap_or_else(|error| panic!("{} ACP handshake failed: {error:?}", kind.program()));
        assert_eq!(runtime.protocol, "acpV1");
        assert!(runtime.version.is_some());
        eprintln!("{}: resume={}", kind.program(), runtime.can_resume);
    }

    #[test]
    fn official_runtime_manifests_use_supported_packages() {
        assert_eq!(
            package_manifest(RuntimeKind::Codex)["dependencies"]["@openai/codex"],
            "latest"
        );
        assert_eq!(
            package_manifest(RuntimeKind::Claude)["dependencies"]["@agentclientprotocol/claude-agent-acp"],
            "latest"
        );
        assert_eq!(
            package_manifest(RuntimeKind::Claude)["dependencies"]["@anthropic-ai/claude-code"],
            "latest"
        );
        assert_eq!(
            package_manifest(RuntimeKind::OpenCode)["dependencies"]["@opencode/cli"],
            "^2.0.0"
        );
    }

    #[test]
    fn provider_profiles_require_opencode_v2() {
        assert!(!open_code_v2("1.9.9"));
        assert!(open_code_v2("2.0.0"));
        assert!(open_code_v2("v2.1.3"));
        assert!(!open_code_v2("unknown"));
    }

    #[test]
    fn inventory_prefers_app_managed_runtimes() {
        let directory = TestDirectory::new();
        let store = directory.store();
        let bin = store
            .directory()
            .join("runtimes")
            .join("codex")
            .join("node_modules")
            .join(".bin");
        fs::create_dir_all(&bin).unwrap();
        #[cfg(windows)]
        fs::write(bin.join("codex.cmd"), "@echo off\r\nexit /b 0\r\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let binary = bin.join("codex");
            fs::write(&binary, "#!/bin/sh\nexit 0\n").unwrap();
            let mut permissions = fs::metadata(&binary).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(binary, permissions).unwrap();
        }

        let info = inventory(&store)
            .into_iter()
            .find(|runtime| runtime.kind == RuntimeKind::Codex)
            .unwrap();
        assert!(info.available);
        assert!(matches!(info.source, Some(Source::Managed)));
    }
}
