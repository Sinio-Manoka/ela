use std::sync::Arc;

use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

use super::{
    credentials::{CredentialVault, SystemVault},
    error::{Error, Result},
    sessions::RuntimeKind,
    store::Store,
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum ProviderKind {
    OpenAi,
    Anthropic,
    Google,
    Ollama,
    OpenAiCompatible,
    OpenCodeCatalog,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProviderSettings {
    pub kind: ProviderKind,
    pub name: String,
    pub base_url: Option<String>,
    pub model: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Provider {
    pub id: Uuid,
    #[serde(flatten)]
    pub settings: ProviderSettings,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProviderState {
    pub selected_provider_id: Option<Uuid>,
    pub providers: Vec<Provider>,
}

impl ProviderState {
    pub fn get(&self, id: Uuid) -> Result<&Provider> {
        Ok(&self.providers[self.index_of(id)?])
    }

    fn index_of(&self, id: Uuid) -> Result<usize> {
        self.providers
            .iter()
            .position(|provider| provider.id == id)
            .ok_or(Error::NotFound("Provider not found."))
    }
}

pub(super) struct ProviderBinding {
    pub profile: Provider,
    pub key: Option<String>,
}

#[derive(Clone)]
pub(super) struct ProviderService {
    store: Store,
    vault: Arc<dyn CredentialVault>,
}

impl ProviderService {
    pub fn new(store: Store) -> Self {
        Self::with_vault(store, Arc::new(SystemVault))
    }

    pub fn with_vault(store: Store, vault: Arc<dyn CredentialVault>) -> Self {
        Self { store, vault }
    }

    pub fn list(&self) -> Result<ProviderState> {
        self.store.read(|data| Ok(data.providers.clone()))
    }

    pub fn save(&self, id: Option<Uuid>, settings: ProviderSettings) -> Result<Provider> {
        let settings = settings.validate()?;
        self.store.update(|data| {
            let state = &mut data.providers;
            let provider = if let Some(id) = id {
                let index = state.index_of(id)?;
                let profile = &mut state.providers[index];
                let old = &profile.settings;
                if (old.kind != settings.kind || old.endpoint()? != settings.endpoint()?)
                    && self.vault.has_key(id)?
                {
                    return Err(Error::Conflict(
                        "Clear the saved API key before changing the provider or endpoint.",
                    ));
                }
                profile.settings = settings;
                profile.clone()
            } else {
                let profile = Provider {
                    id: Uuid::new_v4(),
                    settings,
                };
                state.providers.push(profile.clone());
                profile
            };
            Ok(provider)
        })
    }

    pub fn select(&self, id: Option<Uuid>) -> Result<()> {
        self.store.update(|data| {
            if let Some(id) = id {
                data.providers.index_of(id)?;
            }
            data.providers.selected_provider_id = id;
            Ok(())
        })
    }

    pub fn remove(&self, id: Uuid) -> Result<()> {
        self.store.update(|data| {
            let state = &mut data.providers;
            let index = state.index_of(id)?;
            self.vault.remove_key(id)?;
            state.providers.remove(index);
            if state.selected_provider_id == Some(id) {
                state.selected_provider_id = None;
            }
            Ok(())
        })
    }

    pub fn has_key(&self, id: Uuid) -> Result<bool> {
        self.store.read(|data| {
            data.providers.index_of(id)?;
            self.vault.has_key(id)
        })
    }

    pub fn set_key(&self, id: Uuid, key: Option<&str>) -> Result<()> {
        // Hold the same lock as provider removal so a key cannot outlive its profile.
        self.store.read(|data| {
            let profile = data.providers.get(id)?;
            match key {
                Some(key) => {
                    let key = key.trim();
                    validate_key(key, profile.settings.endpoint()?.as_ref())?;
                    self.vault.store_key(id, key)
                }
                None => self.vault.remove_key(id),
            }
        })
    }

    pub fn bind(&self, id: Uuid, runtime: RuntimeKind) -> Result<ProviderBinding> {
        self.store.read(|data| {
            let profile = data.providers.get(id)?.clone();
            profile.settings.kind.ensure_runtime(runtime)?;
            let endpoint = profile.settings.endpoint()?;
            let key = self.vault.load_key(id)?;
            if let Some(key) = &key {
                validate_key(key, endpoint.as_ref())?;
            }
            Ok(ProviderBinding { profile, key })
        })
    }
}

impl ProviderKind {
    pub fn ensure_runtime(self, runtime: RuntimeKind) -> Result<()> {
        if runtime != RuntimeKind::OpenCode {
            return Err(Error::InvalidInput(
                "Use the OpenCode runtime to apply an Ela provider profile.",
            ));
        }
        Ok(())
    }
}

impl ProviderSettings {
    pub fn endpoint(&self) -> Result<Option<Url>> {
        let (default, version) = match self.kind {
            ProviderKind::OpenAi => ("https://api.openai.com/v1", "/v1"),
            ProviderKind::Anthropic => ("https://api.anthropic.com/v1", "/v1"),
            ProviderKind::Google => (
                "https://generativelanguage.googleapis.com/v1beta",
                "/v1beta",
            ),
            ProviderKind::Ollama => ("http://127.0.0.1:11434/v1", "/v1"),
            ProviderKind::OpenAiCompatible => ("", "/"),
            ProviderKind::OpenCodeCatalog if self.base_url.is_none() => return Ok(None),
            ProviderKind::OpenCodeCatalog => ("", "/"),
        };
        let base = self.base_url.as_deref().unwrap_or(default);
        let mut url = Url::parse(&validate_url(base)?)
            .map_err(|_| Error::InvalidInput("A valid provider base URL is required."))?;
        let path = url.path().trim_end_matches('/');
        let path = if path.is_empty() {
            version.to_owned()
        } else {
            path.to_owned()
        };
        url.set_path(&path);
        Ok(Some(url))
    }

    fn validate(mut self) -> Result<Self> {
        self.name = self.name.trim().to_owned();
        self.model = self.model.trim().to_owned();
        if self.name.is_empty() || self.model.is_empty() {
            return Err(Error::InvalidInput("Provider name and model are required."));
        }
        if self
            .model
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
            || self.model.contains(['{', '}'])
        {
            return Err(Error::InvalidInput(
                "The model ID contains unsupported characters.",
            ));
        }
        if self.kind == ProviderKind::OpenCodeCatalog {
            catalog_model(&self.model)?;
        }
        self.base_url = self
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(validate_url)
            .transpose()?;
        if matches!(self.kind, ProviderKind::OpenAiCompatible) && self.base_url.is_none() {
            return Err(Error::InvalidInput(
                "A custom provider requires a base URL.",
            ));
        }
        Ok(self)
    }
}

pub(super) fn catalog_model(value: &str) -> Result<(&str, &str)> {
    let invalid = Error::InvalidInput("Use an OpenCode model ID in provider/model format.");
    let Some((provider, model)) = value.split_once('/') else {
        return Err(invalid);
    };
    if provider.is_empty()
        || !provider
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        || model.is_empty()
        || model
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
        || model.contains(['{', '}'])
    {
        return Err(invalid);
    }
    Ok((provider, model))
}

fn validate_key(key: &str, endpoint: Option<&Url>) -> Result<()> {
    if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(Error::InvalidInput(
            "Enter a nonempty API key without spaces or control characters.",
        ));
    }
    let endpoint = endpoint.ok_or(Error::InvalidInput(
        "Set a base URL to use a vault key with this catalog provider, or use the runtime's sign-in.",
    ))?;
    let loopback = endpoint.host().is_some_and(|host| match host {
        url::Host::Domain(domain) => domain == "localhost",
        url::Host::Ipv4(ip) => ip.is_loopback(),
        url::Host::Ipv6(ip) => ip.is_loopback(),
    });
    if endpoint.scheme() != "https" && !loopback {
        return Err(Error::InvalidInput(
            "A remote provider must use HTTPS when an API key is configured.",
        ));
    }
    Ok(())
}

fn validate_url(input: &str) -> Result<String> {
    let error =
        Error::InvalidInput("Use an HTTP(S) base URL without credentials, query, or fragment.");
    let url = match Url::parse(input) {
        Ok(url) => url,
        Err(_) => return Err(error),
    };
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(error);
    }
    Ok(url.into())
}
