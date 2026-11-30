use std::sync::Arc;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::backend::{
    credentials::CredentialVault,
    error::{Error, Result},
};

const CHUNK_BYTES: usize = 1800;
const MAX_CHUNKS: usize = 32;

// OAuth credentials can exceed Windows Credential Manager's per-record limit.
pub(super) struct Vault(pub Arc<dyn CredentialVault>);

#[derive(Serialize, Deserialize)]
struct Manifest {
    #[serde(rename = "elaMcpVaultChunks")]
    chunks: Vec<Uuid>,
}

impl Vault {
    fn manifest(text: &str) -> Result<Option<Manifest>> {
        let value: serde_json::Value = serde_json::from_str(text).map_err(|_| {
            Error::CredentialVault("Invalid MCP vault entry. Sign out and sign in again.".into())
        })?;
        if value.get("elaMcpVaultChunks").is_none() {
            return Ok(None);
        }
        let manifest: Manifest = serde_json::from_value(value)
            .map_err(|_| Error::CredentialVault("Invalid MCP vault index.".into()))?;
        if manifest.chunks.is_empty() || manifest.chunks.len() > MAX_CHUNKS {
            return Err(Error::CredentialVault(
                "Invalid MCP vault index size.".into(),
            ));
        }
        Ok(Some(manifest))
    }

    fn cleanup(&self, chunks: &[Uuid]) {
        for id in chunks {
            if self.0.remove_key(*id).is_err() {
                tracing::warn!(
                    "Could not remove a retired MCP credential fragment from the OS vault"
                );
            }
        }
    }
}

impl CredentialVault for Vault {
    fn has_key(&self, id: Uuid) -> Result<bool> {
        Ok(self.load_key(id)?.is_some())
    }

    fn load_key(&self, id: Uuid) -> Result<Option<String>> {
        let Some(text) = self.0.load_key(id)? else {
            return Ok(None);
        };
        let Some(manifest) = Self::manifest(&text)? else {
            return Ok(Some(text));
        };
        let mut secret = String::new();
        for chunk in manifest.chunks {
            let part = self
                .0
                .load_key(chunk)?
                .filter(|value| value.len() <= CHUNK_BYTES)
                .ok_or_else(|| {
                    Error::CredentialVault(
                        "An MCP credential fragment is missing. Sign out and sign in again.".into(),
                    )
                })?;
            secret.push_str(&part);
        }
        Ok(Some(secret))
    }

    fn store_key(&self, id: Uuid, secret: &str) -> Result<()> {
        if secret.len() > CHUNK_BYTES * MAX_CHUNKS {
            return Err(Error::CredentialVault(
                "MCP credentials exceed the 56 KiB vault limit.".into(),
            ));
        }
        let old = self
            .0
            .load_key(id)?
            .map(|text| Self::manifest(&text))
            .transpose()?
            .flatten();
        let mut chunks = Vec::new();
        let result = (|| {
            let mut start = 0;
            while start < secret.len() {
                let mut end = (start + CHUNK_BYTES).min(secret.len());
                while !secret.is_char_boundary(end) {
                    end -= 1;
                }
                let chunk = Uuid::new_v4();
                self.0.store_key(chunk, &secret[start..end])?;
                chunks.push(chunk);
                start = end;
            }
            if chunks.is_empty() {
                return Err(Error::CredentialVault(
                    "Cannot store empty MCP credentials.".into(),
                ));
            }
            self.0.store_key(
                id,
                &serde_json::to_string(&Manifest {
                    chunks: chunks.clone(),
                })?,
            )
        })();
        if result.is_err() {
            self.cleanup(&chunks);
        } else if let Some(old) = old {
            self.cleanup(&old.chunks);
        }
        result
    }

    fn remove_key(&self, id: Uuid) -> Result<()> {
        let old = self
            .0
            .load_key(id)?
            .map(|text| Self::manifest(&text))
            .transpose()?
            .flatten();
        self.0.remove_key(id)?;
        if let Some(old) = old {
            self.cleanup(&old.chunks);
        }
        Ok(())
    }
}
