use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use uuid::Uuid;

use super::{
    credentials::CredentialVault,
    error::{Error, Result},
    memory::{self, Edit, Graph, Node, NodeKind, Scope},
    providers::{AgentDefault, ProviderKind, ProviderService, ProviderSettings},
    sessions::{self, RuntimeKind},
    store::Store,
    workspaces,
};

pub(super) struct TestDirectory(pub(super) PathBuf);

impl TestDirectory {
    pub(super) fn new() -> Self {
        Self::under(&std::env::temp_dir())
    }

    pub(super) fn under(base: &std::path::Path) -> Self {
        let path = base.join(format!("ela-backend-test-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    pub(super) fn store(&self) -> Store {
        Store::new(self.0.join("app"))
    }

    pub(super) fn workspace(&self, name: &str) -> String {
        let path = self.0.join(name);
        fs::create_dir(&path).unwrap();
        path.into_os_string().into_string().unwrap()
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn add_memory_note(
    store: &Store,
    scope: Scope,
    content: &str,
    revision: u64,
) -> Result<Graph> {
    memory::apply(
        store,
        scope,
        vec![Edit::UpsertNode {
            node: Node {
                id: Uuid::new_v4(),
                kind: NodeKind::Note,
                title: "Fixture note".into(),
                content: content.into(),
            },
        }],
        revision,
    )
}

#[test]
fn workspace_ids_and_memory_scopes_survive_restart() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let path = temp.workspace("project");
    let first = workspaces::open(&store, &path).unwrap();
    let second = workspaces::open(&store, &temp.workspace("other project")).unwrap();
    assert_eq!(
        workspaces::list(&store).unwrap().active_workspace_id,
        Some(second.id)
    );

    let first_scope = Scope::Workspace {
        workspace_id: first.id,
    };
    add_memory_note(&store, Scope::Global, "Global", 0).unwrap();
    add_memory_note(&store, first_scope, "Project context", 0).unwrap();

    let reopened_store = temp.store();
    let same_workspace = workspaces::open(&reopened_store, &format!("{path}/.")).unwrap();
    assert_eq!(same_workspace.id, first.id);
    let catalog = workspaces::list(&reopened_store).unwrap();
    assert_eq!(catalog.workspaces.len(), 2);
    assert_eq!(catalog.active_workspace_id, Some(first.id));
    assert_eq!(
        memory::get(&reopened_store, Scope::Global).unwrap().nodes[0].content,
        "Global"
    );
    assert_eq!(
        memory::get(&reopened_store, first_scope).unwrap().nodes[0].content,
        "Project context"
    );
    let second_scope = Scope::Workspace {
        workspace_id: second.id,
    };
    assert!(
        memory::get(&reopened_store, second_scope)
            .unwrap()
            .nodes
            .is_empty()
    );
    assert!(matches!(
        memory::get(
            &reopened_store,
            Scope::Workspace {
                workspace_id: Uuid::new_v4()
            }
        ),
        Err(Error::NotFound(_))
    ));
    assert!(matches!(
        workspaces::open(&reopened_store, "relative"),
        Err(Error::InvalidInput(_))
    ));

    workspaces::select(&reopened_store, Some(second.id)).unwrap();
    assert_eq!(
        workspaces::list(&reopened_store)
            .unwrap()
            .active_workspace_id,
        Some(second.id)
    );
    workspaces::select(&reopened_store, None).unwrap();
    assert!(
        workspaces::list(&reopened_store)
            .unwrap()
            .active_workspace_id
            .is_none()
    );

    workspaces::rename(&reopened_store, first.id, "Renamed project").unwrap();
    workspaces::select(&reopened_store, Some(first.id)).unwrap();
    workspaces::archive(&reopened_store, first.id).unwrap();
    let catalog = workspaces::list(&temp.store()).unwrap();
    assert_eq!(catalog.workspaces.len(), 1);
    assert!(catalog.active_workspace_id.is_none());
    assert!(matches!(
        memory::get(&temp.store(), first_scope),
        Err(Error::NotFound(_))
    ));

    let restored = workspaces::open(&temp.store(), &path).unwrap();
    assert_eq!(restored.id, first.id);
    assert_eq!(restored.name, "Renamed project");
    assert_eq!(
        memory::get(&temp.store(), first_scope).unwrap().nodes[0].content,
        "Project context"
    );
}

#[test]
fn concurrent_memory_writes_reject_a_stale_revision() {
    let temp = TestDirectory::new();
    let first_store = temp.store();
    let second_store = temp.store();
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| add_memory_note(&first_store, Scope::Global, "first", 0));
        let second = scope.spawn(|| add_memory_note(&second_store, Scope::Global, "second", 0));
        (first.join().unwrap(), second.join().unwrap())
    });

    let saved = match (first, second) {
        (Ok(saved), Err(Error::Conflict(_))) | (Err(Error::Conflict(_)), Ok(saved)) => saved,
        other => panic!("Expected one write and one conflict, got {other:?}"),
    };
    let loaded = memory::get(&temp.store(), Scope::Global).unwrap();
    assert_eq!(loaded.revision, 1);
    assert_eq!(loaded.nodes, saved.nodes);
}

#[derive(Default)]
pub(super) struct FakeVault(Mutex<HashMap<Uuid, String>>);

impl CredentialVault for FakeVault {
    fn has_key(&self, id: Uuid) -> Result<bool> {
        Ok(self.0.lock().unwrap().contains_key(&id))
    }

    fn load_key(&self, id: Uuid) -> Result<Option<String>> {
        Ok(self.0.lock().unwrap().get(&id).cloned())
    }

    fn store_key(&self, id: Uuid, key: &str) -> Result<()> {
        self.0.lock().unwrap().insert(id, key.to_owned());
        Ok(())
    }

    fn remove_key(&self, id: Uuid) -> Result<()> {
        self.0.lock().unwrap().remove(&id);
        Ok(())
    }
}

#[test]
fn provider_profiles_persist_without_api_keys() {
    let temp = TestDirectory::new();
    let vault = Arc::new(FakeVault::default());
    let service = ProviderService::with_vault(temp.store(), vault.clone());
    let mut settings = ProviderSettings {
        kind: ProviderKind::OpenAiCompatible,
        name: "Test provider".into(),
        model: "local-test".into(),
        base_url: Some("https://user:password@example.test/v1".into()),
    };
    assert!(matches!(
        service.save(None, settings.clone()),
        Err(Error::InvalidInput(_))
    ));
    settings.base_url = Some("http://localhost:11434/v1".into());
    let provider = service.save(None, settings.clone()).unwrap();
    assert!(!service.has_key(provider.id).unwrap());
    service.set_key(provider.id, Some("fake-test-key")).unwrap();
    let mut changed = settings.clone();
    changed.base_url = Some("https://different.example.test/v1".into());
    assert!(matches!(
        service.save(Some(provider.id), changed),
        Err(Error::Conflict(_))
    ));
    service.select(Some(provider.id)).unwrap();
    settings.model = "updated-model".into();
    service.save(Some(provider.id), settings).unwrap();

    let reopened = ProviderService::with_vault(temp.store(), vault.clone());
    let state = reopened.list().unwrap();
    assert_eq!(state.selected_provider_id, Some(provider.id));
    assert_eq!(state.providers.len(), 1);
    assert_eq!(state.providers[0].settings.model, "updated-model");
    assert!(reopened.has_key(provider.id).unwrap());
    let data = fs::read_to_string(temp.0.join("app/backend.json")).unwrap();
    assert!(!data.contains("fake-test-key"));

    reopened.set_key(provider.id, None).unwrap();
    assert!(!reopened.has_key(provider.id).unwrap());
    reopened
        .set_key(provider.id, Some("fake-replacement-key"))
        .unwrap();
    reopened.remove(provider.id).unwrap();
    let state = reopened.list().unwrap();
    assert!(state.selected_provider_id.is_none());
    assert!(state.providers.is_empty());
    assert!(!vault.has_key(provider.id).unwrap());
}

#[test]
fn default_agent_and_chat_model_survive_reopening_the_store() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let service = ProviderService::with_vault(store.clone(), Arc::new(FakeVault::default()));
    service
        .set_default_agent(AgentDefault {
            runtime: RuntimeKind::Codex,
            model_id: Some("native-model".into()),
            provider_id: None,
        })
        .unwrap();
    let workspace = workspaces::open(&store, &temp.workspace("workspace")).unwrap();
    let session = sessions::create_with_model(
        &store,
        workspace.id,
        RuntimeKind::Codex,
        "Test chat".into(),
        None,
        Some("native-model".into()),
    )
    .unwrap();
    sessions::set_model(&store, session.id, Some("chat-model".into())).unwrap();

    let reopened = temp.store();
    let service = ProviderService::with_vault(reopened.clone(), Arc::new(FakeVault::default()));
    let default = service.list().unwrap().default_agent.unwrap();
    assert_eq!(default.runtime, RuntimeKind::Codex);
    assert_eq!(default.model_id.as_deref(), Some("native-model"));
    assert_eq!(
        sessions::get(&reopened, session.id)
            .unwrap()
            .model_id
            .as_deref(),
        Some("chat-model")
    );
}

#[test]
fn default_effort_is_saved_per_runtime_and_provider() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let service = ProviderService::with_vault(store.clone(), Arc::new(FakeVault::default()));
    let provider = service
        .save(
            None,
            ProviderSettings {
                kind: ProviderKind::OpenAi,
                name: "OpenAI".into(),
                model: "gpt-4.1".into(),
                base_url: None,
            },
        )
        .unwrap();

    service
        .set_default_effort(RuntimeKind::Codex, None, "Low".into())
        .unwrap();
    service
        .set_default_effort(RuntimeKind::Claude, None, "High".into())
        .unwrap();
    service
        .set_default_effort(RuntimeKind::OpenCode, Some(provider.id), "Medium".into())
        .unwrap();

    let reopened = ProviderService::with_vault(temp.store(), Arc::new(FakeVault::default()));
    let efforts = reopened.list().unwrap().default_efforts;
    assert_eq!(
        efforts.get("runtime:codex").map(String::as_str),
        Some("Low")
    );
    assert_eq!(
        efforts.get("runtime:claude").map(String::as_str),
        Some("High")
    );
    assert_eq!(
        efforts
            .get(&format!("provider:{}", provider.id))
            .map(String::as_str),
        Some("Medium")
    );
    assert!(
        reopened
            .set_default_effort(RuntimeKind::Codex, None, "Max".into())
            .is_err()
    );
    reopened.remove(provider.id).unwrap();
    assert!(
        !reopened
            .list()
            .unwrap()
            .default_efforts
            .contains_key(&format!("provider:{}", provider.id))
    );
}

#[test]
fn memory_view_reports_global_and_only_the_selected_project() {
    let temp = TestDirectory::new();
    let store = temp.store();
    let first = workspaces::open(&store, &temp.workspace("first")).unwrap();
    let other = workspaces::open(&store, &temp.workspace("other")).unwrap();
    add_memory_note(&store, Scope::Global, "Preferences", 0).unwrap();
    add_memory_note(
        &store,
        Scope::Workspace {
            workspace_id: first.id,
        },
        "first only",
        0,
    )
    .unwrap();
    let snapshot = memory::view(&temp.store(), Some(first.id)).unwrap();
    assert_eq!(snapshot.global.revision, 1);
    let project = snapshot.project.unwrap();
    assert_eq!(project.workspace_id, first.id);
    assert_eq!(project.graph.nodes[0].content, "first only");
    assert!(
        memory::view(&store, Some(other.id))
            .unwrap()
            .project
            .unwrap()
            .graph
            .nodes
            .is_empty()
    );
    assert!(memory::view(&store, None).unwrap().project.is_none());
    assert!(matches!(
        memory::view(&store, Some(Uuid::new_v4())),
        Err(Error::NotFound(_))
    ));
}
