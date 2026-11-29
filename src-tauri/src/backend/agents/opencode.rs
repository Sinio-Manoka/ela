use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
};

use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::backend::{
    error::{Error, Result},
    process,
    providers::{ProviderBinding, ProviderKind, catalog_model},
    rpc::{Rpc, Wire},
    runtimes,
    sessions::RuntimeKind,
    store::Store,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::backend) struct CatalogModel {
    id: String,
    provider_id: String,
    model_id: String,
}

pub(in crate::backend) fn catalog(store: &Store, root: &Path) -> Result<Vec<CatalogModel>> {
    let mut command = runtimes::command(store, RuntimeKind::OpenCode, root)?;
    let output = process::output(
        command.arg("models").env("NO_COLOR", "1"),
        "OpenCode",
        4 * 1024 * 1024,
    )?;
    if output.code != Some(0) || output.truncated {
        return Err(Error::Runtime(
            "OpenCode could not list its available models.".into(),
        ));
    }
    let stdout = std::str::from_utf8(&output.bytes)
        .map_err(|_| Error::Runtime("OpenCode returned an invalid model catalog.".into()))?;
    Ok(parse_catalog(stdout))
}

fn parse_catalog(stdout: &str) -> Vec<CatalogModel> {
    let mut ids: Vec<_> = stdout.lines().map(str::trim).collect();
    ids.sort_unstable();
    ids.dedup();
    ids.into_iter()
        .filter_map(|id| {
            let (provider_id, model_id) = catalog_model(id).ok()?;
            Some(CatalogModel {
                id: id.into(),
                provider_id: provider_id.into(),
                model_id: model_id.into(),
            })
        })
        .collect()
}

pub(super) struct Launch {
    pub model: String,
    _config: Option<TempConfig>,
    _relay: Option<Relay>,
}

impl Launch {
    pub fn configure(command: &mut Command, binding: ProviderBinding) -> Result<Self> {
        let settings = &binding.profile.settings;
        let (provider, model) = match settings.kind {
            ProviderKind::OpenCodeCatalog => {
                let (provider, model) = catalog_model(&settings.model)?;
                (provider.to_owned(), model)
            }
            ProviderKind::OpenAi => ("openai".to_owned(), settings.model.as_str()),
            ProviderKind::Anthropic => ("anthropic".to_owned(), settings.model.as_str()),
            ProviderKind::Google => ("google".to_owned(), settings.model.as_str()),
            ProviderKind::Ollama => ("ollama".to_owned(), settings.model.as_str()),
            ProviderKind::OpenAiCompatible => (
                format!("ela-{}", binding.profile.id.simple()),
                settings.model.as_str(),
            ),
        };
        let full_model = format!("{provider}/{model}");
        let custom = settings.kind == ProviderKind::OpenAiCompatible;
        let endpoint = settings.endpoint()?;
        let relay = binding
            .key
            .map(|key| {
                let endpoint = endpoint.as_ref().ok_or(Error::InvalidInput(
                    "A vault key needs a known provider endpoint.",
                ))?;
                Relay::start(endpoint.as_str(), key)
            })
            .transpose()?;
        let needs_override = settings.base_url.is_some() || custom || relay.is_some();
        if !needs_override {
            return Ok(Self {
                model: full_model,
                _config: None,
                _relay: None,
            });
        }

        let mut provider_settings = json!({});
        if let Some(relay) = &relay {
            provider_settings["baseURL"] = json!(relay.endpoint);
            provider_settings["apiKey"] = json!("{env:ELA_PROVIDER_RELAY_TOKEN}");
            command.env("ELA_PROVIDER_RELAY_TOKEN", &relay.marker);
            let bypass = std::env::var("NO_PROXY").unwrap_or_default();
            command.env("NO_PROXY", format!("127.0.0.1,localhost,{bypass}"));
        } else if let Some(endpoint) = endpoint {
            provider_settings["baseURL"] = json!(endpoint.as_str().trim_end_matches('/'));
        }
        let mut provider_config = json!({ "settings":provider_settings });
        if custom {
            provider_config["package"] = json!("@opencode/ai/providers/openai-compatible");
            provider_config["models"] = json!({(model):{}});
        }
        let config = TempConfig::write(json!({
            "model":full_model,
            "providers": { (provider): provider_config },
            "permissions":[{"action":"*","resource":"*","effect":"ask"}]
        }))?;
        command
            .env_remove("OPENCODE_CONFIG_CONTENT")
            .env("OPENCODE_CONFIG", &config.0);
        Ok(Self {
            model: full_model,
            _config: Some(config),
            _relay: relay,
        })
    }
}

struct TempConfig(PathBuf);

impl TempConfig {
    fn write(config: Value) -> Result<Self> {
        let path = std::env::temp_dir().join(format!("ela-provider-{}.json", Uuid::new_v4()));
        let mut file = File::create_new(&path)?;
        let temporary = Self(path);
        let result = (|| -> Result<()> {
            serde_json::to_writer(&mut file, &config)?;
            file.flush()?;
            Ok(())
        })();
        drop(file);
        result?;
        Ok(temporary)
    }
}

impl Drop for TempConfig {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

struct Relay {
    endpoint: String,
    marker: String,
    _rpc: Rpc,
    _events: mpsc::Receiver<Value>,
}

impl Relay {
    fn start(endpoint: &str, key: String) -> Result<Self> {
        let mut command = process::command("node", &std::env::temp_dir())?;
        command
            .args(["--eval", include_str!("provider_relay.cjs")])
            .env_remove("NODE_OPTIONS");
        let (rpc, events) = Rpc::start(
            &mut command,
            "Provider credential relay",
            Wire::JsonRpcLines,
        )?;
        let result = rpc.request("configure", json!({"endpoint":endpoint, "key":key}))?;
        let field = |name: &str| {
            result[name].as_str().map(str::to_owned).ok_or_else(|| {
                Error::Runtime("The provider relay returned an invalid address.".into())
            })
        };
        Ok(Self {
            endpoint: field("endpoint")?,
            marker: field("marker")?,
            _rpc: rpc,
            _events: events,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        providers::{ProviderService, ProviderSettings},
        sessions::RuntimeKind,
        tests::{FakeVault, TestDirectory},
    };
    use std::sync::Arc;

    #[test]
    fn catalog_preserves_model_paths_from_any_provider() {
        let models = parse_catalog(
            "openai/one\nopenrouter/team/model\nopenai/one\nstatus: ready\ngoogle/two",
        );
        assert_eq!(models.len(), 3);
        assert_eq!(models[2].id, "openrouter/team/model");
        assert_eq!(models[2].provider_id, "openrouter");
        assert_eq!(models[2].model_id, "team/model");
    }

    #[test]
    fn saved_key_stays_in_relay_and_the_relay_streams_to_the_configured_endpoint() {
        let temp = TestDirectory::new();
        let mut upstream = process::command("node", &temp.0).unwrap();
        upstream.args([
            "--eval",
            r#"
            const http = require("node:http");
            const rl = require("node:readline").createInterface({ input: process.stdin });
            const server = http.createServer((request, response) => {
                if (request.headers.authorization !== "Bearer fake-vault-key") {
                    response.writeHead(401);
                    response.end("fake-vault-key");
                    return;
                }
                if (request.url === "/v1/rejected") {
                    response.writeHead(403);
                    response.end("fake-vault-key");
                    return;
                }
                if (request.url !== "/v1/chat/completions") {
                    response.writeHead(404);
                    response.end();
                    return;
                }
                response.writeHead(200, { "content-type": "text/event-stream" });
                response.write("data: first\n\n");
                setTimeout(() => response.end("data: second\n\n"), 20);
            });
            rl.on("line", (line) => {
                const { id } = JSON.parse(line);
                server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({
                    id, result: `http://127.0.0.1:${server.address().port}/v1`,
                })));
            });
        "#,
        ]);
        let (upstream, _events) =
            Rpc::start(&mut upstream, "Fixture provider", Wire::JsonRpcLines).unwrap();
        let endpoint = upstream.request("start", json!({})).unwrap();
        let store = temp.store();
        let service = ProviderService::with_vault(store.clone(), Arc::new(FakeVault::default()));
        let profile = service
            .save(
                None,
                ProviderSettings {
                    kind: ProviderKind::OpenAiCompatible,
                    name: "Fixture gateway".into(),
                    model: "team/test-model".into(),
                    base_url: Some(endpoint.as_str().unwrap().into()),
                },
            )
            .unwrap();
        service.set_key(profile.id, Some("fake-vault-key")).unwrap();
        let mut model_process = process::command("node", &temp.0).unwrap();
        let launch = Launch::configure(
            &mut model_process,
            service.bind(profile.id, RuntimeKind::OpenCode).unwrap(),
        )
        .unwrap();
        let provider = format!("ela-{}", profile.id.simple());
        assert_eq!(launch.model, format!("{provider}/team/test-model"));
        let config_path = launch._config.as_ref().unwrap().0.clone();
        let contents = fs::read_to_string(&config_path).unwrap();
        let config: Value = serde_json::from_str(&contents).unwrap();
        assert_eq!(
            config["providers"][&provider]["settings"]["apiKey"],
            "{env:ELA_PROVIDER_RELAY_TOKEN}"
        );
        assert!(
            config["providers"][&provider]["models"]
                .get("team/test-model")
                .is_some()
        );
        assert!(!contents.contains("fake-vault-key"));
        assert!(
            !fs::read_to_string(store.directory().join("backend.json"))
                .unwrap()
                .contains("fake-vault-key")
        );
        assert!(model_process.get_envs().all(|(_, value)| {
            !value.is_some_and(|v| v.to_string_lossy().contains("fake-vault-key"))
        }));

        let relay = launch._relay.as_ref().unwrap();
        let output = process::output(
            model_process.args([
                "--eval",
                r#"
                const assert = require("node:assert/strict");
                const base = process.argv[1];
                const token = process.env.ELA_PROVIDER_RELAY_TOKEN;
                const request = (path, key) => fetch(base + path, {
                    method: "POST", headers: { authorization: "Bearer " + key },
                    body: "{}", signal: AbortSignal.timeout(4000),
                });
                (async () => {
                    const unauthorized = await request("/chat/completions", "wrong");
                    assert.equal(unauthorized.status, 401);
                    await unauthorized.text();
                    const rejected = await request("/rejected", token);
                    assert.equal(rejected.status, 403);
                    assert.ok(!(await rejected.text()).includes("fake-vault-key"));
                    const reply = await request("/chat/completions", token);
                    assert.equal(reply.status, 200);
                    assert.match(reply.headers.get("content-type"), /event-stream/);
                    assert.equal(await reply.text(), "data: first\n\ndata: second\n\n");
                    console.log("stream verified");
                })().catch((error) => { console.log(error.message); process.exitCode = 1; });
            "#,
                "--",
                &relay.endpoint,
            ]),
            "Fixture API client",
            4096,
        )
        .unwrap();
        assert_eq!(
            output.code,
            Some(0),
            "{}",
            String::from_utf8_lossy(&output.bytes)
        );
        assert!(String::from_utf8_lossy(&output.bytes).contains("stream verified"));
        drop(launch);
        assert!(!config_path.exists());
    }
}
