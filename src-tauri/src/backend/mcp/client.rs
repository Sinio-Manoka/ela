use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use rmcp::{
    RoleClient, ServiceExt,
    model::{ClientConfig, PaginatedRequestParams, Tool},
    service::RunningService,
    transport::{
        StreamableHttpClientTransport, TokioChildProcess,
        auth::{
            AuthClient, AuthError, AuthorizationManager, AuthorizationRequest, CredentialStore,
            OAuthState, StoredCredentials,
        },
        streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::watch,
};
use uuid::Uuid;

use super::{Hub, Server, Transport};
use crate::backend::{
    error::{Error, Result},
    process,
};

pub(super) type Client = RunningService<RoleClient, ClientConfig>;

#[derive(Default)]
pub(super) struct Connections {
    clients: Mutex<HashMap<Uuid, (Uuid, Arc<Client>)>>,
    connecting: tokio::sync::Mutex<()>,
    auth: Mutex<HashMap<Uuid, (Uuid, watch::Sender<bool>)>>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Secret {
    Bearer { token: String },
    OAuth { credentials: StoredCredentials },
}

#[derive(Clone)]
struct VaultStore {
    hub: Hub,
    server: Server,
}

#[derive(Clone, Default)]
struct StagedStore(Arc<Mutex<Option<StoredCredentials>>>);

#[async_trait::async_trait]
impl CredentialStore for StagedStore {
    async fn load(&self) -> std::result::Result<Option<StoredCredentials>, AuthError> {
        Ok(self.0.lock().unwrap().clone())
    }
    async fn save(&self, credentials: StoredCredentials) -> std::result::Result<(), AuthError> {
        *self.0.lock().unwrap() = Some(credentials);
        Ok(())
    }
    async fn clear(&self) -> std::result::Result<(), AuthError> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[async_trait::async_trait]
impl CredentialStore for VaultStore {
    async fn load(&self) -> std::result::Result<Option<StoredCredentials>, AuthError> {
        let value = self
            .hub
            .store
            .read(|data| {
                if !data.mcp_servers.iter().any(|s| {
                    s.id == self.server.id
                        && s.revision == self.server.revision
                        && s.settings.enabled
                }) {
                    return Err(Error::Conflict("This MCP authorization was revoked."));
                }
                self.hub.vault.load_key(self.server.id)
            })
            .map_err(vault_error)?;
        value
            .map(|text| match serde_json::from_str::<Secret>(&text) {
                Ok(Secret::OAuth { credentials }) => Ok(Some(credentials)),
                Ok(Secret::Bearer { .. }) => Ok(None),
                Err(_) => Err(AuthError::CredentialStoreError(
                    "Invalid saved MCP credentials. Sign out and sign in again.".into(),
                )),
            })
            .transpose()
            .map(Option::flatten)
    }

    async fn save(&self, credentials: StoredCredentials) -> std::result::Result<(), AuthError> {
        let text = serde_json::to_string(&Secret::OAuth { credentials }).map_err(|_| {
            AuthError::CredentialStoreError("Could not encode MCP credentials.".into())
        })?;
        self.hub
            .store
            .read(|data| {
                if !data.mcp_servers.iter().any(|s| {
                    s.id == self.server.id
                        && s.revision == self.server.revision
                        && s.settings.enabled
                }) {
                    return Err(Error::Conflict("This MCP authorization was revoked."));
                }
                self.hub.vault.store_key(self.server.id, &text)
            })
            .map_err(vault_error)
    }

    async fn clear(&self) -> std::result::Result<(), AuthError> {
        self.hub
            .store
            .read(|data| {
                if data
                    .mcp_servers
                    .iter()
                    .any(|s| s.id == self.server.id && s.revision == self.server.revision)
                {
                    self.hub.vault.remove_key(self.server.id)?;
                }
                Ok(())
            })
            .map_err(vault_error)
    }
}

fn vault_error(_: Error) -> AuthError {
    AuthError::CredentialStoreError("The OS vault could not read or save MCP credentials.".into())
}

fn http_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| Error::Unavailable("Could not create the MCP HTTP client.".into()))
}

pub(super) async fn tools(client: &Client) -> Result<Vec<Tool>> {
    let mut tools = Vec::new();
    let mut cursor = None;
    for _ in 0..16 {
        let mut params = PaginatedRequestParams::default();
        params.cursor = cursor.clone();
        let page = client.list_tools(Some(params)).await.map_err(|_| {
            Error::Runtime(
                "The MCP server could not list tools. Check it in Settings or sign in again."
                    .into(),
            )
        })?;
        for tool in page.tools {
            if tools.len() >= 256 || serde_json::to_vec(&tool)?.len() > 16 * 1024 {
                return Err(Error::Runtime(
                    "MCP catalog limit exceeded (256 tools, 16 KiB per definition).".into(),
                ));
            }
            tools.push(tool);
        }
        match page.next_cursor {
            None => return Ok(tools),
            Some(next) if cursor.as_ref() != Some(&next) => cursor = Some(next),
            _ => {
                return Err(Error::Runtime(
                    "The MCP server repeated its tool-list cursor.".into(),
                ));
            }
        }
    }
    Err(Error::Runtime(
        "The MCP server exceeded 16 tool-list pages.".into(),
    ))
}

impl Hub {
    pub(super) fn invalidate(&self, id: Uuid) {
        self.cancel_sign_in(id);
        self.disconnect(id);
    }

    fn disconnect(&self, id: Uuid) {
        if let Some((_, client)) = self.inner.clients.lock().unwrap().remove(&id) {
            client.cancellation_token().cancel();
        }
    }

    fn replace_secret(&self, server: &Server, secret: Option<Secret>) -> Result<()> {
        self.store.update(|data| {
            let current = data
                .mcp_servers
                .iter_mut()
                .find(|s| s.id == server.id && s.revision == server.revision)
                .ok_or(Error::Conflict(
                    "The MCP server changed. Try again with its current settings.",
                ))?;
            if let Some(secret) = secret {
                self.vault
                    .store_key(server.id, &serde_json::to_string(&secret)?)?;
            } else {
                self.vault.remove_key(server.id)?;
            }
            current.revision = Uuid::new_v4();
            Ok(())
        })?;
        self.disconnect(server.id);
        Ok(())
    }

    pub fn set_token(&self, id: Uuid, token: Option<String>) -> Result<()> {
        let server = self.server(id)?;
        if !matches!(server.settings.transport, Transport::Http { .. }) {
            return Err(Error::InvalidInput(
                "Only remote MCP servers use bearer tokens.",
            ));
        }
        match token {
            Some(token)
                if !token.trim().is_empty()
                    && token.len() <= 1800
                    && !token.chars().any(char::is_control) =>
            {
                self.replace_secret(&server, Some(Secret::Bearer { token }))?;
            }
            Some(_) => {
                return Err(Error::InvalidInput(
                    "Enter a bearer token of up to 1,800 bytes, without control characters.",
                ));
            }
            None => self.replace_secret(&server, None)?,
        }
        self.invalidate(id);
        Ok(())
    }

    pub fn sign_out(&self, id: Uuid) -> Result<()> {
        self.replace_secret(&self.server(id)?, None)?;
        self.invalidate(id);
        Ok(())
    }

    pub fn cancel_sign_in(&self, id: Uuid) {
        if let Some((_, cancel)) = self.inner.auth.lock().unwrap().remove(&id) {
            let _ = cancel.send(true);
        }
    }

    pub async fn check(&self, id: Uuid) -> Result<usize> {
        let server = self.server(id)?;
        self.current(&server)?;
        let client = self.connection(&server).await?;
        let tools = tokio::time::timeout(Duration::from_secs(15), tools(&client))
            .await
            .map_err(|_| Error::Runtime("The MCP tool listing timed out.".into()))??;
        self.current(&server)?;
        Ok(tools.len())
    }

    pub(super) async fn connection(&self, server: &Server) -> Result<Arc<Client>> {
        self.current(server)?;
        let _connecting = self.inner.connecting.lock().await;
        self.current(server)?;
        if let Some((revision, client)) = self.inner.clients.lock().unwrap().get(&server.id) {
            if *revision == server.revision && !client.is_closed() {
                return Ok(client.clone());
            }
        }
        self.disconnect(server.id);
        let client = tokio::time::timeout(Duration::from_secs(20), self.open(server))
            .await
            .map_err(|_| {
                Error::Runtime(
                    "The MCP connection timed out. Check the executable, URL, or sign-in.".into(),
                )
            })??;
        let client = Arc::new(client);
        let inserted =
            self.store.read(|data| {
                if !data.mcp_servers.iter().any(|s| {
                    s.id == server.id && s.revision == server.revision && s.settings.enabled
                }) {
                    return Err(Error::Conflict("The MCP server changed while connecting."));
                }
                self.inner
                    .clients
                    .lock()
                    .unwrap()
                    .insert(server.id, (server.revision, client.clone()));
                Ok(())
            });
        if let Err(error) = inserted {
            client.cancellation_token().cancel();
            return Err(error);
        }
        Ok(client)
    }

    async fn open(&self, server: &Server) -> Result<Client> {
        let config = ClientConfig::default();
        match &server.settings.transport {
            Transport::Stdio {
                command,
                args,
                env_vars,
            } => {
                let mut command =
                    process::at(std::path::Path::new(command), self.store.directory());
                command.args(args).env_clear();
                for name in [
                    "PATH",
                    "SystemRoot",
                    "WINDIR",
                    "TEMP",
                    "TMP",
                    "HOME",
                    "USERPROFILE",
                    "APPDATA",
                    "LOCALAPPDATA",
                ]
                .into_iter()
                .chain(env_vars.iter().map(String::as_str))
                {
                    if let Some(value) = std::env::var_os(name) {
                        command.env(name, value);
                    }
                }
                let mut command = tokio::process::Command::from(command);
                command
                    .kill_on_drop(true)
                    .stderr(std::process::Stdio::null());
                let transport = TokioChildProcess::new(command).map_err(|_| {
                    Error::Runtime("The local MCP executable could not start.".into())
                })?;
                config.serve(transport).await.map_err(|_| {
                    Error::Runtime("The local process did not complete the MCP handshake.".into())
                })
            }
            Transport::Http { url, .. } => {
                let secret = self
                    .vault
                    .load_key(server.id)?
                    .map(|text| serde_json::from_str::<Secret>(&text))
                    .transpose()
                    .map_err(|_| {
                        Error::CredentialVault(
                            "Invalid MCP credentials. Sign out and sign in again.".into(),
                        )
                    })?;
                let mut transport_config =
                    StreamableHttpClientTransportConfig::with_uri(url.clone());
                transport_config.max_sse_event_size = 512 * 1024;
                transport_config.max_json_response_size = 512 * 1024;
                transport_config.max_error_response_size = 8 * 1024;
                match secret {
                    Some(Secret::OAuth { .. }) => {
                        let mut manager =
                            AuthorizationManager::new(url.clone()).await.map_err(|_| {
                                Error::Runtime("OAuth discovery failed for this MCP server.".into())
                            })?;
                        manager.set_credential_store(VaultStore {
                            hub: self.clone(),
                            server: server.clone(),
                        });
                        if !manager.initialize_from_store().await.map_err(|_| {
                            Error::CredentialVault(
                                "Could not restore MCP sign-in. Sign in again.".into(),
                            )
                        })? {
                            return Err(Error::Unavailable(
                                "This MCP server needs sign-in.".into(),
                            ));
                        }
                        config.serve(StreamableHttpClientTransport::with_client(
                            AuthClient::new(http_client()?, manager), transport_config,
                        )).await.map_err(|_| Error::Runtime("The authenticated MCP connection failed. Check the server or sign in again.".into()))
                    }
                    secret => {
                        if let Some(Secret::Bearer { token }) = secret {
                            transport_config.auth_header = Some(token);
                        }
                        config.serve(StreamableHttpClientTransport::with_client(http_client()?, transport_config))
                            .await.map_err(|error| {
                                if error.auth_challenge().is_some() {
                                    Error::Unavailable("This MCP server requires authentication. Use Sign in or save a bearer token.".into())
                                } else {
                                    Error::Runtime("The remote MCP handshake failed. Verify the Streamable HTTP URL and authentication.".into())
                                }
                            })
                    }
                }
            }
        }
    }

    pub async fn sign_in(
        &self,
        id: Uuid,
        open_url: impl FnOnce(String) -> Result<()>,
    ) -> Result<()> {
        let server = self.server(id)?;
        let Transport::Http { url, client_id } = &server.settings.transport else {
            return Err(Error::InvalidInput(
                "Browser sign-in is available for remote MCP servers.",
            ));
        };
        self.current(&server)?;
        let (cancel, mut cancelled) = watch::channel(false);
        let attempt = Uuid::new_v4();
        {
            let mut auth = self.inner.auth.lock().unwrap();
            if auth.contains_key(&id) {
                return Err(Error::Conflict("Sign-in is already in progress."));
            }
            auth.insert(id, (attempt, cancel));
        }
        let result = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(180), async {
                let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
                let redirect = format!("http://127.0.0.1:{}/callback", listener.local_addr()?.port());
                let mut manager = AuthorizationManager::new(url.clone()).await
                    .map_err(|_| Error::Runtime("Could not discover this server's OAuth endpoints.".into()))?;
                let staged = StagedStore::default();
                manager.set_credential_store(staged.clone());
                let mut state = OAuthState::Unauthorized(manager);
                let mut request = AuthorizationRequest::new(redirect.clone()).with_client_name("Ela");
                if let Some(client_id) = client_id {
                    request = request.with_preregistered_client(client_id);
                }
                state.start_authorization(request).await
                    .map_err(|_| Error::Runtime("OAuth setup failed. The server must support public-client registration, or supply its registered client ID.".into()))?;
                let authorize = state.get_authorization_url().await
                    .map_err(|_| Error::Runtime("The authorization server did not supply a sign-in URL.".into()))?;
                let parsed = url::Url::parse(&authorize).map_err(|_| Error::Runtime("Invalid sign-in URL.".into()))?;
                if parsed.scheme() != "https" {
                    return Err(Error::Runtime("OAuth sign-in requires an HTTPS authorization endpoint.".into()));
                }
                open_url(authorize)?;
                loop {
                    let (mut socket, _) = listener.accept().await?;
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    tokio::time::timeout(Duration::from_secs(3), (&mut reader).take(8192).read_line(&mut line)).await
                        .map_err(|_| Error::Runtime("OAuth callback timed out.".into()))??;
                    let target = line.split_whitespace().nth(1).unwrap_or("");
                    if !target.starts_with("/callback?") {
                        socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
                        continue;
                    }
                    let callback = format!("{}{}", redirect.trim_end_matches("/callback"), target);
                    if state.handle_callback_url(&callback).await.is_err() {
                        socket.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
                        return Err(Error::Runtime("MCP sign-in was denied or its callback was invalid. No credentials were saved.".into()));
                    }
                    self.current(&server)?;
                    let credentials = staged.0.lock().unwrap().clone()
                        .filter(|credentials| credentials.token_response.is_some())
                        .ok_or_else(|| Error::CredentialVault("No MCP authorization was returned.".into()))?;
                    self.replace_secret(&server, Some(Secret::OAuth { credentials }))?;
                    let body = "Signed in to Ela. You can close this tab.\n";
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    if socket.write_all(response.as_bytes()).await.is_err() {
                        tracing::warn!("MCP sign-in succeeded, but the browser callback disconnected");
                    }
                    return Ok(());
                }
            }) => result.map_err(|_| Error::Runtime("MCP sign-in expired after three minutes.".into()))?,
            _ = cancelled.changed() => Err(Error::Runtime("MCP sign-in cancelled.".into())),
        };
        let mut auth = self.inner.auth.lock().unwrap();
        if auth.get(&id).is_some_and(|(active, _)| *active == attempt) {
            auth.remove(&id);
        }
        result
    }
}
