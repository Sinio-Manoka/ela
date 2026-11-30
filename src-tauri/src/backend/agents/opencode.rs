use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::protocol::Driver;
use crate::backend::{
    error::{Error, Result},
    permissions::PermissionMode,
    process,
    providers::{ProviderBinding, ProviderKind, canonical_catalog_model, catalog_model},
    rpc::{Rpc, Wire},
    runtimes,
    sessions::{RuntimeKind, TurnStatus},
    store::Store,
};

pub(in crate::backend) fn test_connection(store: &Store, binding: ProviderBinding) -> Result<()> {
    let model = binding.profile.settings.model.clone();
    let directory = std::env::temp_dir().join(format!("ela-connection-{}", Uuid::new_v4()));
    fs::create_dir(&directory)?;
    let result = (|| {
        let mut command = runtimes::command(store, RuntimeKind::OpenCode, &directory)?;
        command.arg("acp").env(
            "OPENCODE_CONFIG_CONTENT",
            r#"{"permissions":[{"action":"*","resource":"*","effect":"deny"}]}"#,
        );
        let mut driver =
            Driver::spawn_with_profile(RuntimeKind::OpenCode, &mut command, Some(binding))?;
        check_reply(&mut driver, &directory, &model)
    })();
    let _ = fs::remove_dir(&directory);
    result
}

fn check_reply(driver: &mut Driver, directory: &Path, model: &str) -> Result<()> {
    let session = driver
        .connect(
            directory,
            None,
            PermissionMode::Ask,
            None,
            "Reply concisely.",
        )
        .map_err(|_| {
            Error::Runtime(format!(
                "OpenCode could not start a session with {model}. Check that this model is available in OpenCode."
            ))
        })?;
    let turn = driver.prompt(
        session,
        "Reply with OK.".into(),
        PermissionMode::Ask,
        None,
        &[],
    )?;
    let deadline = Instant::now() + Duration::from_secs(25);
    let mut received_text = false;
    while Instant::now() < deadline {
        if let Ok(event) = driver.events.recv_timeout(Duration::from_millis(20)) {
            if let Some(id) = event.get("id") {
                if event["method"] == "session/request_permission" {
                    driver
                        .rpc
                        .respond(id.clone(), json!({"outcome":{"outcome":"cancelled"}}))?;
                } else {
                    driver.rpc.unsupported(id.clone())?;
                }
            } else if event["method"] == "session/update" && turn.matches(&event["params"]) {
                let update = &event["params"]["update"];
                received_text |= update["sessionUpdate"] == "agent_message_chunk"
                    && update["content"]["text"]
                        .as_str()
                        .is_some_and(|text| !text.trim().is_empty());
            }
            continue;
        }
        if let Some(result) = turn.acp_status() {
            return if received_text && matches!(result, Ok(TurnStatus::Completed)) {
                Ok(())
            } else {
                Err(Error::Runtime(
                    "The model did not return a reply. Check the API key, endpoint, and model access.".into(),
                ))
            };
        }
    }
    Err(Error::Runtime("The model took too long to respond.".into()))
}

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
                let (provider, model) = canonical_catalog_model(&settings.model)?;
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
            "providers": { (provider): provider_config }
        }))?;
        command.env("OPENCODE_CONFIG", &config.0);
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
    #[ignore = "installs OpenCode and runs a model request against a local fixture"]
    fn connection_probe_checks_model_and_credentials_before_persisting() {
        let temp = TestDirectory::new();
        let store = temp.store();
        runtimes::install(&store, RuntimeKind::OpenCode).unwrap();
        let mut upstream = process::command("node", &temp.0).unwrap();
        upstream.args(["--eval", r#"
            const http = require("node:http");
            const server = http.createServer(async (request, response) => {
              if (request.url !== "/v1/chat/completions" || request.headers.authorization !== "Bearer fixture-key") {
                response.writeHead(401).end('{"error":{"message":"Unauthorized"}}');
                return;
              }
              const chunks = [];
              for await (const chunk of request) chunks.push(chunk);
              const input = JSON.parse(Buffer.concat(chunks));
              if (!["fixture-model", "deepseek-flash", "deepseek-v4-pro"].includes(input.model) || !JSON.stringify(input.messages).includes("Reply with OK.")) {
                response.writeHead(400).end('{"error":{"message":"Unexpected request"}}');
                return;
              }
              response.writeHead(200, {"content-type":"text/event-stream"});
              const send = (delta, finish_reason) => response.write("data: " + JSON.stringify({
                id:"fixture", model:input.model, object:"chat.completion.chunk", created:1,
                choices:[{index:0,delta,finish_reason}]
              }) + "\n\n");
              send({role:"assistant",content:"OK from " + input.model}, null);
              send({}, "stop");
              response.end("data: [DONE]\n\n");
            });
            require("node:readline").createInterface({input:process.stdin}).on("line", line => {
              const {id} = JSON.parse(line);
              server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({
                id, result: "http://127.0.0.1:" + server.address().port + "/v1"
              })));
            });
        "#]);
        let (upstream, _events) =
            Rpc::start(&mut upstream, "Fixture provider", Wire::JsonRpcLines).unwrap();
        let url = upstream.request("start", json!({})).unwrap();
        let service = ProviderService::with_vault(store.clone(), Arc::new(FakeVault::default()));
        let settings = ProviderSettings {
            kind: ProviderKind::OpenAiCompatible,
            name: "Fixture".into(),
            base_url: Some(url.as_str().unwrap().into()),
            model: "fixture-model".into(),
        };
        let verify = |binding| test_connection(&store, binding);
        assert!(
            service
                .verify_and_save(None, settings.clone(), Some("wrong"), verify)
                .is_err()
        );
        assert!(service.list().unwrap().providers.is_empty());
        let saved = service
            .verify_and_save(None, settings.clone(), Some("fixture-key"), verify)
            .unwrap();
        assert_eq!(service.list().unwrap().providers[0].id, saved.id);
        assert!(service.has_key(saved.id).unwrap());

        let deepseek = ProviderSettings {
            kind: ProviderKind::OpenCodeCatalog,
            name: "DeepSeek".into(),
            model: "deepseek/deepseek-v4-flash".into(),
            ..settings
        };
        let saved = service
            .verify_and_save(None, deepseek, Some("fixture-key"), verify)
            .unwrap();
        assert_eq!(saved.settings.model, "deepseek/deepseek-flash");
        assert!(service.has_key(saved.id).unwrap());

        let workspace =
            crate::backend::workspaces::open(&store, &temp.workspace("workspace")).unwrap();
        let session = crate::backend::sessions::create_with_model(
            &store,
            workspace.id,
            RuntimeKind::OpenCode,
            "Model switch".into(),
            Some(saved.id),
            Some("deepseek/deepseek-v4-pro".into()),
        )
        .unwrap();
        let agents = super::super::Agents::default();
        let mcp = crate::backend::mcp::Hub::new(store.clone(), crate::backend::memory::Search::default());
        let prompt = || super::super::Prompt {
            text: "Reply with OK.".into(),
            include_global_memory: false,
            include_workspace_memory: false,
            attachments: Vec::new(),
            attachment_source_ids: Vec::new(),
            resolved_sources: Vec::new(),
            effort: None,
            read_only_workspace: false,
        };
        assert_eq!(
            agents
                .send(&store, &service, &mcp, session.id, prompt(), |_| true)
                .unwrap(),
            TurnStatus::Completed
        );
        crate::backend::sessions::set_model(
            &store,
            session.id,
            Some("deepseek/deepseek-flash".into()),
        )
        .unwrap();
        assert_eq!(
            agents
                .send(&store, &service, &mcp, session.id, prompt(), |_| true)
                .unwrap(),
            TurnStatus::Completed
        );
        let history = crate::backend::sessions::history(&store, session.id).unwrap();
        assert_eq!(history[1].text, "OK from deepseek-v4-pro");
        assert_eq!(history[3].text, "OK from deepseek-flash");
    }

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
            service
                .bind(profile.id, RuntimeKind::OpenCode, None)
                .unwrap(),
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
