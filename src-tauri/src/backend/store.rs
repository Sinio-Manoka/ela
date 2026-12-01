use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    error::{Error, Result},
    memory::MemoryState,
    permissions::PermissionState,
    providers::ProviderState,
    sessions::SessionCatalog,
    workspaces::WorkspaceState,
};

const SCHEMA_VERSION: u32 = 2;

#[derive(Deserialize, Serialize)]
pub(super) struct Data {
    version: u32,
    pub workspaces: WorkspaceState,
    pub memories: MemoryState,
    #[serde(default)]
    pub knowledge_settings: super::memory::Settings,
    pub providers: ProviderState,
    #[serde(default)]
    pub sessions: SessionCatalog,
    #[serde(default)]
    pub permissions: PermissionState,
    #[serde(default)]
    pub attachment_links: HashMap<String, PathBuf>,
    #[serde(default)]
    pub mcp_servers: Vec<super::mcp::Server>,
}

impl Default for Data {
    fn default() -> Self {
        Self {
            version: SCHEMA_VERSION,
            workspaces: WorkspaceState::default(),
            memories: MemoryState::default(),
            knowledge_settings: super::memory::Settings::default(),
            providers: ProviderState::default(),
            sessions: SessionCatalog::default(),
            permissions: PermissionState::default(),
            attachment_links: HashMap::new(),
            mcp_servers: Vec::new(),
        }
    }
}

#[derive(Clone)]
pub(super) struct Store {
    directory: PathBuf,
}

impl Store {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    pub fn directory(&self) -> &Path {
        &self.directory
    }

    pub fn read<T>(&self, read: impl FnOnce(&Data) -> Result<T>) -> Result<T> {
        let _lock = self.lock()?;
        read(&self.load()?)
    }

    pub fn update<T>(&self, update: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let _lock = self.lock()?;
        let mut data = self.load()?;
        let result = update(&mut data)?;
        self.save(&data)?;
        Ok(result)
    }

    fn lock(&self) -> Result<File> {
        fs::create_dir_all(&self.directory)?;
        // The separate lock file stays in place when the data file is replaced.
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.directory.join("backend.lock"))?;
        file.lock()?;
        Ok(file)
    }

    fn load(&self) -> Result<Data> {
        let file = match File::open(self.data_path()) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Data::default()),
            Err(error) => return Err(error.into()),
        };
        let mut data: Data = serde_json::from_reader(BufReader::new(file))?;
        if !matches!(data.version, 1 | SCHEMA_VERSION) {
            return Err(Error::Storage("Unsupported Ela data version.".into()));
        }
        // Graph deserialization handles the old text format. The next successful write records v2.
        data.version = SCHEMA_VERSION;
        Ok(data)
    }

    fn save(&self, data: &Data) -> Result<()> {
        let temporary = self
            .directory
            .join(format!("backend-{}.tmp", Uuid::new_v4()));
        let file = File::create_new(&temporary)?;
        let result = self.replace(file, &temporary, data);
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }

    fn replace(&self, file: File, temporary: &Path, data: &Data) -> Result<()> {
        let mut writer = BufWriter::new(file);
        serde_json::to_writer(&mut writer, data)?;
        writer.flush()?;
        writer.get_ref().sync_all()?;
        drop(writer);
        fs::rename(temporary, self.data_path())?;
        Ok(())
    }

    fn data_path(&self) -> PathBuf {
        self.directory.join("backend.json")
    }
}
