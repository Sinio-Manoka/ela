use std::{
    env,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

use super::error::{Error, Result};

pub(super) fn executable(program: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    for directory in env::split_paths(&path).filter(|path| path.is_absolute()) {
        if let Some(candidate) = executable_in(&directory, program) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(windows)]
pub(super) fn executable_in(directory: &Path, program: &str) -> Option<PathBuf> {
    ["exe", "cmd", "bat", "com"]
        .into_iter()
        .map(|extension| directory.join(program).with_extension(extension))
        .find(|candidate| candidate.is_file())
}

#[cfg(unix)]
pub(super) fn executable_in(directory: &Path, program: &str) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let candidate = directory.join(program);
    candidate
        .metadata()
        .is_ok_and(|item| item.is_file() && item.permissions().mode() & 0o111 != 0)
        .then_some(candidate)
}

pub(super) fn command(program: &str, root: &Path) -> Result<Command> {
    let program = executable(program).ok_or_else(|| {
        Error::Unavailable(format!(
            "{program} is not installed or is missing from PATH."
        ))
    })?;
    Ok(at(&program, root))
}

pub(super) fn at(program: &Path, root: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(root);
    // Keep a GUI-launched helper from flashing a console. Its I/O is provided explicitly.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub(super) fn spawn(command: &mut Command, label: &str) -> Result<Child> {
    command.spawn().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Error::Unavailable(format!("{label} is not installed or is missing from PATH."))
        } else {
            Error::Runtime(format!("{label} could not start: {error}"))
        }
    })
}

pub(super) struct Output {
    pub code: Option<i32>,
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

pub(super) fn output(command: &mut Command, label: &str, limit: usize) -> Result<Output> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = spawn(command, label)?;
    let mut bytes = Vec::new();
    let result = child
        .stdout
        .take()
        .unwrap()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes);
    let truncated = bytes.len() > limit;
    if result.is_err() || truncated {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    bytes.truncate(limit);
    Ok(Output {
        code: status.code(),
        bytes,
        truncated,
    })
}
