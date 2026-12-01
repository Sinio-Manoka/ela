use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::backend::{
    error::{Error, Result},
    store::Store,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(in crate::backend) enum ModelId {
    Base2m,
    Base4m,
    #[default]
    #[serde(alias = "multilingual-e5-base")]
    Base8m,
    Retrieval32m,
    Multilingual128m,
}

struct Model {
    id: ModelId,
    repo: &'static str,
    revision: &'static str,
    tier: &'static str,
    languages: &'static str,
    ram_mib: [u32; 2],
    assets: &'static [(u64, &'static str)],
}

const FILES: [&str; 3] = ["config.json", "model.safetensors", "tokenizer.json"];
const ENGLISH_TOKENIZER: (u64, &str) = (
    683666,
    "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50",
);
const MODELS: [Model; 5] = [
    Model {
        id: ModelId::Base2m,
        repo: "potion-base-2M",
        revision: "389b9f64be5aa4ae7a6bc6fe95ef20ce485ae5da",
        tier: "Very low",
        languages: "English",
        ram_mib: [15, 40],
        assets: &[
            (
                200,
                "b2a89173391ca774c2d7323090a993a9a1553faa5b40eb37bb7cec6685fbea47",
            ),
            (
                7559256,
                "f95ffde02ad06f63ae38eb9d400038cd5ccaf8411ec3cb650c6025113f96cbb8",
            ),
            ENGLISH_TOKENIZER,
        ],
    },
    Model {
        id: ModelId::Base4m,
        repo: "potion-base-4M",
        revision: "9b3cff412d30be9ae8603fe10224c224f3401869",
        tier: "Low",
        languages: "English",
        ram_mib: [25, 65],
        assets: &[
            (
                202,
                "90a28f209637bea10a440b69c1b41b72a24c4cb7d378030172f89c671c254c80",
            ),
            (
                15118424,
                "8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a",
            ),
            ENGLISH_TOKENIZER,
        ],
    },
    Model {
        id: ModelId::Base8m,
        repo: "potion-base-8M",
        revision: "bf8b056651a2c21b8d2565580b8569da283cab23",
        tier: "Medium",
        languages: "English",
        ram_mib: [40, 100],
        assets: &[
            (
                202,
                "2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553",
            ),
            (
                30236760,
                "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2",
            ),
            ENGLISH_TOKENIZER,
        ],
    },
    Model {
        id: ModelId::Retrieval32m,
        repo: "potion-retrieval-32M",
        revision: "6fc8051fab2a1e0ee76689cf08c853792ac285e7",
        tier: "Medium high",
        languages: "English retrieval",
        ram_mib: [145, 300],
        assets: &[
            (
                202,
                "63c00d90824c832c04ec1d02b6a983fb90489bf049f29fbff15ba481b8a432ee",
            ),
            (
                129210456,
                "07609e5bd33aad37900b3fd62f4ec96f6daec88ca4d46b9d8b928bfababf6ea0",
            ),
            (
                1493150,
                "7d75cbc54318138807c401b0f0c9721117c628b39de8e8e0edb6cb17e0ee7d18",
            ),
        ],
    },
    Model {
        id: ModelId::Multilingual128m,
        repo: "potion-multilingual-128M",
        revision: "73908c3438cf03b6a01bcb9611d62b23d0726f08",
        tier: "High",
        languages: "101 languages",
        ram_mib: [550, 1200],
        assets: &[
            (
                271,
                "595e4cab2093732efd5dbe084fd5c1826b5eea693b73b4c1fd971672867d2e54",
            ),
            (
                512361560,
                "14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397",
            ),
            (
                18616131,
                "19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1",
            ),
        ],
    },
];

impl Model {
    fn files(&self) -> impl Iterator<Item = (&'static str, (u64, &'static str))> {
        FILES.into_iter().zip(self.assets.iter().copied())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct ModelInfo {
    id: ModelId,
    name: &'static str,
    tier: &'static str,
    languages: &'static str,
    ram_mib: [u32; 2],
    download_bytes: u64,
    bundled: bool,
    installed: bool,
    source: String,
}

fn model(id: ModelId) -> &'static Model {
    &MODELS[match id {
        ModelId::Base2m => 0,
        ModelId::Base4m => 1,
        ModelId::Base8m => 2,
        ModelId::Retrieval32m => 3,
        ModelId::Multilingual128m => 4,
    }]
}

impl ModelId {
    #[cfg(test)]
    pub fn name(self) -> &'static str {
        model(self).repo
    }

    pub fn local_directory(self, store: &Store) -> PathBuf {
        let entry = model(self);
        store
            .directory()
            .join("knowledge-models")
            .join(format!("{}-{}", entry.repo, entry.revision))
    }

    pub fn installed(self, store: &Store) -> bool {
        self == Self::Base8m || complete(&self.local_directory(store), model(self))
    }
}

fn complete(directory: &Path, entry: &Model) -> bool {
    entry.files().all(|(name, (size, _))| {
        fs::metadata(directory.join(name))
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() == size)
    })
}

pub(in crate::backend) fn list(store: &Store) -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|entry| ModelInfo {
            id: entry.id,
            name: entry.repo,
            tier: entry.tier,
            languages: entry.languages,
            ram_mib: entry.ram_mib,
            download_bytes: entry.assets.iter().map(|(bytes, _)| bytes).sum(),
            bundled: entry.id == ModelId::Base8m,
            installed: entry.id.installed(store),
            source: format!(
                "https://huggingface.co/minishlab/{}/tree/{}",
                entry.repo, entry.revision
            ),
        })
        .collect()
}

pub(in crate::backend) async fn install(store: &Store, id: ModelId) -> Result<()> {
    if id.installed(store) {
        return Ok(());
    }
    let entry = model(id);
    let destination = id.local_directory(store);
    let root = store.directory().join("knowledge-models");
    fs::create_dir_all(&root)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("install.lock"))?;
    lock.try_lock()
        .map_err(|_| Error::Conflict("Another knowledge model is being installed."))?;
    if id.installed(store) {
        return Ok(());
    }
    let stage = root.join(format!("pending-{}", Uuid::new_v4()));
    fs::create_dir(&stage)?;
    let result = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(900))
            .build()
            .map_err(|_| Error::Unavailable("Could not start the model download.".into()))?;
        for (name, (size, checksum)) in entry.files() {
            let url = format!(
                "https://huggingface.co/minishlab/{}/resolve/{}/{name}",
                entry.repo, entry.revision
            );
            let mut response = client
                .get(url)
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
                .map_err(|_| Error::Unavailable(format!("Could not download {name}.")))?;
            let mut file = fs::File::create_new(stage.join(name))?;
            let mut digest = Sha256::new();
            let mut received = 0u64;
            while let Some(bytes) = response.chunk().await.map_err(|_| {
                Error::Unavailable(format!("The download of {name} was interrupted."))
            })? {
                received += bytes.len() as u64;
                if received > size {
                    return Err(Error::Unavailable(
                        "The model download exceeded its expected size.".into(),
                    ));
                }
                digest.update(&bytes);
                file.write_all(&bytes)?;
            }
            if received != size || hex::encode(digest.finalize()) != checksum {
                return Err(Error::Unavailable(format!(
                    "The checksum of {name} did not match."
                )));
            }
            file.sync_all()?;
        }
        fs::write(stage.join("LICENSE"), include_str!("../../../resources/knowledge-model/LICENSE"))?;
        if destination.exists() {
            let invalid = root.join(format!("incomplete-{}", Uuid::new_v4()));
            fs::rename(&destination, invalid)?;
        }
        fs::rename(&stage, &destination)?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        memory,
        tests::{TestDirectory, add_memory_note},
    };

    #[test]
    fn retired_model_selection_falls_back_to_bundled_potion() {
        let settings: memory::Settings =
            serde_json::from_str(r#"{"model":"multilingual-e5-base","global":false}"#).unwrap();
        assert_eq!(settings.model, ModelId::Base8m);
        assert!(!settings.global);
        assert_eq!(serde_json::to_value(settings).unwrap()["model"], "base8m");
        let temp = TestDirectory::new();
        assert_eq!(list(&temp.store()).len(), 5);
    }

    #[tokio::test]
    #[ignore = "downloads the four optional models from Hugging Face (about 670 MiB total)"]
    async fn installs_and_switches_to_a_verified_embedding_model() {
        let temp = TestDirectory::new();
        let store = temp.store();
        let search = memory::Search::default();
        add_memory_note(
            &store,
            memory::Scope::Global,
            "Cache expires after 12 minutes.",
            0,
        )
        .unwrap();
        let model = ModelId::Base2m;
        let settings = memory::Settings {
            model,
            ..Default::default()
        };
        assert!(memory::set_settings(&store, settings).is_err());
        assert_eq!(
            search
                .query(&store, memory::Scope::Global, "cache expires")
                .unwrap()
                .model,
            ModelId::Base8m.name()
        );
        for model in [
            ModelId::Base2m,
            ModelId::Base4m,
            ModelId::Retrieval32m,
            ModelId::Multilingual128m,
        ] {
            install(&store, model)
                .await
                .unwrap_or_else(|error| panic!("{}: {error:?}", model.name()));
            memory::set_settings(&store, memory::Settings { model, ..settings }).unwrap();
            let answer = search
                .query(&store, memory::Scope::Global, "cache expires")
                .unwrap();
            assert_eq!(answer.model, model.name());
            assert!(
                answer
                    .matches
                    .iter()
                    .any(|found| found.excerpt.contains("12 minutes"))
            );
        }
    }
}
