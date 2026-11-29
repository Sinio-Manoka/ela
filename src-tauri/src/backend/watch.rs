use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
};

use serde::Serialize;
use uuid::Uuid;

use super::error::{Error, Result};

#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum WatchEvent {
    Changed { workspace_id: Uuid },
    Failed { workspace_id: Uuid, message: String },
}

#[derive(Clone, Default)]
pub(super) struct Watches(Arc<Mutex<HashMap<Uuid, Arc<AtomicBool>>>>);

impl Watches {
    pub fn start(
        &self,
        root: PathBuf,
        workspace_id: Uuid,
        send: impl Fn(WatchEvent) -> bool + Send + 'static,
    ) -> Result<Uuid> {
        let id = Uuid::new_v4();
        let stop = Arc::new(AtomicBool::new(false));
        let workers = self.0.clone();
        let (ready, startup) = mpsc::sync_channel(1);
        self.0.lock().unwrap().insert(id, stop.clone());
        std::thread::spawn(move || {
            match platform::Watcher::open(&root) {
                Ok(mut watcher) => {
                    let _ = ready.send(Ok(()));
                    while !stop.load(Ordering::Relaxed) {
                        match watcher.changed() {
                            Ok(true) if !send(WatchEvent::Changed { workspace_id }) => break,
                            Ok(_) => {}
                            Err(error) => {
                                send(WatchEvent::Failed {
                                    workspace_id,
                                    message: error.to_string(),
                                });
                                break;
                            }
                        }
                    }
                }
                Err(error) => {
                    let _ = ready.send(Err(error));
                }
            }
            workers.lock().unwrap().remove(&id);
        });
        startup
            .recv()
            .map_err(|_| Error::Runtime("The workspace watcher exited.".into()))??;
        Ok(id)
    }

    pub fn stop(&self, id: Uuid) {
        if let Some(stop) = self.0.lock().unwrap().remove(&id) {
            stop.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::{io, os::windows::ffi::OsStrExt, path::Path};
    use windows_sys::Win32::{
        Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Storage::FileSystem::{
            FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
            FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FindCloseChangeNotification,
            FindFirstChangeNotificationW, FindNextChangeNotification,
        },
        System::Threading::WaitForSingleObject,
    };

    pub(super) struct Watcher(HANDLE);

    impl Watcher {
        pub fn open(root: &Path) -> io::Result<Self> {
            let path: Vec<_> = root.as_os_str().encode_wide().chain([0]).collect();
            // The path is NUL-terminated and remains valid for the call.
            let handle = unsafe {
                FindFirstChangeNotificationW(
                    path.as_ptr(),
                    1,
                    FILE_NOTIFY_CHANGE_FILE_NAME
                        | FILE_NOTIFY_CHANGE_DIR_NAME
                        | FILE_NOTIFY_CHANGE_LAST_WRITE
                        | FILE_NOTIFY_CHANGE_SIZE,
                )
            };
            if handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        pub fn changed(&mut self) -> io::Result<bool> {
            // This worker owns the live handle and checks cancellation between waits.
            match unsafe { WaitForSingleObject(self.0, 200) } {
                WAIT_TIMEOUT => Ok(false),
                WAIT_OBJECT_0 => {
                    if unsafe { FindNextChangeNotification(self.0) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(true)
                }
                _ => Err(io::Error::last_os_error()),
            }
        }
    }

    impl Drop for Watcher {
        fn drop(&mut self) {
            unsafe { FindCloseChangeNotification(self.0) };
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use std::{io, path::Path};

    pub(super) struct Watcher;

    impl Watcher {
        pub fn open(_: &Path) -> io::Result<Self> {
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "Ela's native watcher currently requires Windows.",
            ))
        }

        pub fn changed(&mut self) -> io::Result<bool> {
            Ok(false)
        }
    }
}
