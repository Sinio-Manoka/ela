use std::collections::BTreeMap;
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
    #[serde(default)]
    pub default_agent: Option<AgentDefault>,
    #[serde(default)]
    pub default_efforts: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentDefault {
    pub runtime: RuntimeKind,
    pub provider_id: Option<Uuid>,
    pub model_id: Option<String>,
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
        self.save_with_key(id, settings, None)
    }

    pub fn save_with_key(
        &self,
        id: Option<Uuid>,
        settings: ProviderSettings,
        key: Option<&str>,
    ) -> Result<Provider> {
        let settings = settings.validate()?;
        if let Some(key) = key {
            validate_key(key, settings.endpoint()?.as_ref())?;
        }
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
                if let Some(key) = key {
                    self.vault.store_key(id, key)?;
                }
                profile.settings = settings;
                profile.clone()
            } else {
                let profile = Provider {
                    id: Uuid::new_v4(),
                    settings,
                };
                if let Some(key) = key {
                    self.vault.store_key(profile.id, key)?;
                }
                state.providers.push(profile.clone());
                profile
            };
            Ok(provider)
        })
    }

    pub fn verify_and_save(
        &self,
        id: Option<Uuid>,
        settings: ProviderSettings,
        key: Option<&str>,
        verify: impl FnOnce(ProviderBinding) -> Result<()>,
    ) -> Result<Provider> {
        let key = key.map(str::trim).filter(|key| !key.is_empty());
        let binding = self.draft_binding(id, settings.clone(), key.map(str::to_owned))?;
        verify(binding)?;
        match key {
            Some(key) => self.save_with_key(id, settings, Some(key)),
            None => self.save(id, settings),
        }
    }

    pub fn select(&self, id: Option<Uuid>) -> Result<()> {
        self.store.update(|data| {
            if let Some(id) = id {
                data.providers.index_of(id)?;
            }
            data.providers.selected_provider_id = id;
            data.providers.default_agent = None;
            Ok(())
        })
    }

    pub fn set_default_agent(&self, mut selection: AgentDefault) -> Result<()> {
        selection.model_id = validate_model_id(selection.model_id)?;
        self.store.update(|data| {
            if let Some(id) = selection.provider_id {
                data.providers
                    .get(id)?
                    .settings
                    .kind
                    .ensure_runtime(selection.runtime)?;
                selection.model_id = None;
            }
            data.providers.selected_provider_id = selection.provider_id;
            data.providers.default_agent = Some(selection);
            Ok(())
        })
    }

    pub fn set_default_effort(
        &self,
        runtime: RuntimeKind,
        provider_id: Option<Uuid>,
        effort: String,
    ) -> Result<()> {
        let effort = validate_effort(&effort)?;
        self.store.update(|data| {
            if let Some(id) = provider_id {
                data.providers
                    .get(id)?
                    .settings
                    .kind
                    .ensure_runtime(runtime)?;
            }
            data.providers
                .default_efforts
                .insert(default_effort_key(runtime, provider_id), effort);
            Ok(())
        })
    }

    pub fn remove(&self, id: Uuid) -> Result<()> {
        self.store.update(|data| {
            let state = &mut data.providers;
            let index = state.index_of(id)?;
            self.vault.remove_key(id)?;
            state.providers.remove(index);
            state
                .default_efforts
                .remove(&default_effort_key(RuntimeKind::OpenCode, Some(id)));
            if state.selected_provider_id == Some(id) {
                state.selected_provider_id = None;
            }
            if state
                .default_agent
                .as_ref()
                .is_some_and(|selection| selection.provider_id == Some(id))
            {
                state.default_agent = None;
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

    pub fn bind(
        &self,
        id: Uuid,
        runtime: RuntimeKind,
        model: Option<&str>,
    ) -> Result<ProviderBinding> {
        self.store.read(|data| {
            let mut profile = data.providers.get(id)?.clone();
            profile.settings.kind.ensure_runtime(runtime)?;
            if let Some(model) = model {
                profile.settings.model = profile.settings.chat_model(model)?;
            }
            let endpoint = profile.settings.endpoint()?;
            let key = self.vault.load_key(id)?;
            if let Some(key) = &key {
                validate_key(key, endpoint.as_ref())?;
            }
            Ok(ProviderBinding { profile, key })
        })
    }

    pub fn draft_binding(
        &self,
        id: Option<Uuid>,
        settings: ProviderSettings,
        key: Option<String>,
    ) -> Result<ProviderBinding> {
        let settings = settings.validate()?;
        let endpoint = settings.endpoint()?;
        let saved_key = if let Some(id) = id {
            self.store.read(|data| {
                let saved = &data.providers.get(id)?.settings;
                let key = self.vault.load_key(id)?;
                if key.is_some() && (saved.kind != settings.kind || saved.endpoint()? != endpoint) {
                    return Err(Error::Conflict(
                        "Clear the saved API key before changing the provider or endpoint.",
                    ));
                }
                Ok(key)
            })?
        } else {
            None
        };
        let key = key
            .map(|key| key.trim().to_owned())
            .filter(|key| !key.is_empty())
            .or(saved_key);
        if let Some(key) = &key {
            validate_key(key, endpoint.as_ref())?;
        }
        let profile = Provider {
            id: id.unwrap_or_else(Uuid::new_v4),
            settings,
        };
        Ok(ProviderBinding { profile, key })
    }
}

fn default_effort_key(runtime: RuntimeKind, provider_id: Option<Uuid>) -> String {
    match provider_id {
        Some(id) => format!("provider:{id}"),
        None => format!("runtime:{}", runtime_key(runtime)),
    }
}

fn runtime_key(runtime: RuntimeKind) -> &'static str {
    match runtime {
        RuntimeKind::Codex => "codex",
        RuntimeKind::Claude => "claude",
        RuntimeKind::Gemini => "gemini",
        RuntimeKind::Antigravity => "antigravity",
        RuntimeKind::Copilot => "copilot",
        RuntimeKind::OpenCode => "openCode",
    }
}

fn validate_effort(value: &str) -> Result<String> {
    match value {
        "Low" | "Medium" | "High" => Ok(value.to_owned()),
        _ => Err(Error::InvalidInput("Choose Low, Medium, or High effort.")),
    }
}

pub(super) fn validate_model_id(value: Option<String>) -> Result<Option<String>> {
    let Some(value) = value else { return Ok(None) };
    if value.is_empty() || value.len() > 256 || value.chars().any(char::is_control) {
        return Err(Error::InvalidInput("Enter a valid model ID."));
    }
    Ok(Some(value))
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
    pub fn chat_model(&self, model: &str) -> Result<String> {
        if self.kind != ProviderKind::OpenCodeCatalog {
            return Err(Error::InvalidInput(
                "This provider profile has a fixed model.",
            ));
        }
        let (provider, _) = catalog_model(&self.model)?;
        let (selected_provider, model) = canonical_catalog_model(model)?;
        if selected_provider != provider {
            return Err(Error::InvalidInput(
                "Choose a model from the chat's API provider.",
            ));
        }
        Ok(format!("{provider}/{model}"))
    }

    pub fn endpoint(&self) -> Result<Option<Url>> {
        let kind = if self.kind == ProviderKind::OpenCodeCatalog && self.base_url.is_none() {
            match catalog_model(&self.model)?.0 {
                "openai" => ProviderKind::OpenAi,
                "anthropic" => ProviderKind::Anthropic,
                "google" => ProviderKind::Google,
                "ollama" => ProviderKind::Ollama,
                _ => ProviderKind::OpenCodeCatalog,
            }
        } else {
            self.kind
        };
        let (default, version) = match kind {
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
            let (provider, model) = canonical_catalog_model(&self.model)?;
            self.model = format!("{provider}/{model}");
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

pub(super) fn canonical_catalog_model(value: &str) -> Result<(&str, &str)> {
    let (provider, model) = catalog_model(value)?;
    // DeepSeek serves both retired Flash IDs through the active Flash model.
    let model = match (provider, model) {
        ("deepseek", "deepseek-v4-flash" | "deepseek-v4-flash-vision-exp") => "deepseek-flash",
        _ => model,
    };
    Ok((provider, model))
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
