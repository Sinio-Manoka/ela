import { useEffect, useState, type FormEvent } from "react";
import { useLayoutPreference } from "@/hooks/use-layout-preference";
import { Check, LoaderCircle, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { AgentIcon } from "@/components/chat/AgentPicker";
import { SettingsChoice } from "@/components/settings/SettingsChoice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { backendMessage, type AgentCatalog } from "@/lib/agent-catalog";
import {
  providerHasApiKey, saveProvider, setProviderApiKey,
  type ProviderSettings,
} from "@/lib/backend/providers";
import { loadProviderCatalog, type CatalogProvider } from "@/lib/provider-catalog";

const blankProvider: ProviderSettings = { kind: "openAiCompatible", name: "", model: "", baseUrl: null };
const customProvider = "$custom";
const fieldInput = "h-7 rounded-md border-border/70 bg-background/60 px-2 text-xs md:text-xs";
const knownProviders = new Set(["openai", "anthropic", "google", "ollama"]);

function providerDraft(settings: ProviderSettings, id: string | null = null) {
  const catalogId = settings.kind === "openAiCompatible" ? customProvider :
    settings.kind === "openCodeCatalog" ? settings.model.split("/")[0] : settings.kind;
  return { id, settings, catalogId };
}

export function ProvidersSettings({ catalog, onOpenRuntimes, initialProviderId }: {
  catalog: AgentCatalog;
  onOpenRuntimes?: () => void;
  initialProviderId?: string;
}) {
  const { sources, reload } = catalog;
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<ReturnType<typeof providerDraft> | null>(() => {
    const profile = sources.find((source) => source.key === initialProviderId)?.profile;
    return profile ? providerDraft(profile, profile.id) : null;
  });
  const [key, setKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [registry, setRegistry] = useState<CatalogProvider[] | null>(null);
  const [loadingRegistry, setLoadingRegistry] = useState(false);
  const [registryRequest, setRegistryRequest] = useState(0);
  const [savedQuery, setQuery] = useLayoutPreference("providers.search");
  const query = savedQuery ?? "";
  const selectedProvider = editing?.settings.kind === "openCodeCatalog"
    ? registry?.find((provider) => provider.id === editing.catalogId)
    : undefined;
  const openCode = sources.find((source) => source.runtime === "openCode" && !source.profile);

  const editingId = editing?.id;
  useEffect(() => {
    let active = true;
    setHasKey(false);
    if (editingId) void providerHasApiKey(editingId).then((present) => {
      if (active) setHasKey(present);
    }).catch(() => {
      if (active) toast.error("Could not check the saved API key.");
    });
    return () => { active = false; };
  }, [editingId]);

  useEffect(() => {
    let active = true;
    setLoadingRegistry(true);
    void loadProviderCatalog()
      .then((providers) => { if (active) setRegistry(providers); })
      .catch(() => {
        if (active) toast.error("Could not load the provider catalog.", {
          action: { label: "Retry", onClick: () => setRegistryRequest((request) => request + 1) },
        });
      })
      .finally(() => { if (active) setLoadingRegistry(false); });
    return () => { active = false; };
  }, [registryRequest]);

  useEffect(() => {
    if (catalog.error) toast.error(catalog.error);
  }, [catalog.error]);

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      toast.error(backendMessage(cause, fallback));
    } finally {
      setBusy(false);
    }
  }

  function edit(settings: ProviderSettings, id: string | null = null) {
    setEditing(providerDraft(settings, id));
    setKey("");
  }

  function updateDraft(changes: Partial<ProviderSettings>) {
    if (!editing) return;
    setEditing({ ...editing, settings: { ...editing.settings, ...changes } });
  }

  function setCatalogDraft(provider: CatalogProvider) {
    setEditing({
      id: null,
      catalogId: provider.id,
      settings: { kind: "openCodeCatalog", name: provider.name, baseUrl: provider.endpoint, model: "" },
    });
    setKey("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || editingBusy || !testable) return;
    if (!openCode?.available) {
      toast.error("Install OpenCode in Runtimes to connect API providers.");
      return;
    }
    setSaving(true);
    try {
      await saveProvider(editing.settings, editing.id, key.trim() || null);
      await reload();
      setKey("");
      setEditing(null);
      toast.success("Connection saved.");
    } catch (cause) {
      toast.error("Could not save the connection.", {
        description: backendMessage(cause, "Check the provider settings and try again."),
      });
    } finally {
      setSaving(false);
    }
  }

  const search = query.trim().toLowerCase();
  const matchingProfiles = sources.filter((source) => source.profile && `${source.name} ${source.profile.model}`.toLowerCase().includes(search));
  const matchingProviders = registry?.filter((provider) => `${provider.name} ${provider.id}`.toLowerCase().includes(search)) ?? [];
  const custom = editing?.settings.kind === "openAiCompatible";
  const hasEndpoint = Boolean(editing?.settings.baseUrl || editing && (
    editing.settings.kind !== "openCodeCatalog" || knownProviders.has(editing.catalogId)
  ));
  const editingBusy = busy || saving;
  const testable = Boolean(editing?.settings.name.trim() && editing.settings.model.trim() && (!custom || editing.settings.baseUrl?.trim()));

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 pb-4 text-xs">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <h2 className="font-medium">API providers</h2>
          <Button size="xs" variant="ghost" disabled={editingBusy} onClick={() => edit(blankProvider)}>
            <Plus className="size-3" />Custom provider
          </Button>
        </div>
        {(onOpenRuntimes || !openCode?.available) && (
          <p className="shrink-0 text-muted-foreground">
            {openCode?.available
              ? "You can also chat with local agents."
              : "Use local agents or install OpenCode for API connections."}
            {onOpenRuntimes && (
              <>{" "}<button type="button" className="underline hover:text-foreground" onClick={onOpenRuntimes}>Open Runtimes</button></>
            )}
          </p>
        )}
        <div className="relative flex shrink-0 items-center">
          <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Search API providers" placeholder="Search providers…" className={`${fieldInput} pl-6.5`}
            value={query} onChange={(event) => setQuery(event.target.value)} />
          {loadingRegistry && <LoaderCircle className="pointer-events-none absolute right-2 size-3 animate-spin text-muted-foreground" aria-label="Loading providers" />}
        </div>
        <div aria-label="API provider list" className="font-list-scroll flex min-h-24 flex-1 flex-col gap-0.5 overflow-y-auto pr-1">
          {matchingProfiles.map((source) => {
            const profile = source.profile;
            return profile && (
              <button key={source.key} type="button" aria-pressed={editingId === profile.id} disabled={editingBusy}
                className="flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left hover:bg-accent/60 aria-pressed:bg-accent"
                onClick={() => edit(profile, profile.id)}>
                <AgentIcon source={source} />
                <span className="min-w-0 flex-1 truncate">{source.name}</span>
                <span className="text-[10px] text-muted-foreground">Saved</span>
              </button>
            );
          })}
          {matchingProviders.map((provider) => {
            const selected = editing?.id === null && editing.catalogId === provider.id;
            return (
              <button key={provider.id} type="button" aria-pressed={selected} disabled={editingBusy}
                className="flex h-7 w-full shrink-0 items-center justify-between gap-2 rounded-md px-2 text-left hover:bg-accent/60 aria-pressed:bg-accent"
                onClick={() => setCatalogDraft(provider)}>
                <span className="min-w-0 flex-1 truncate">{provider.name}</span>
                {selected && <Check className="size-3 text-primary" aria-hidden="true" />}
              </button>
            );
          })}
          {search && !loadingRegistry && !matchingProfiles.length && !matchingProviders.length && (
            <p className="px-2 py-1 text-muted-foreground">No matching providers</p>
          )}
        </div>
        {editing && (
          <form className="shrink-0 space-y-2 pt-1" onSubmit={save}>
            <fieldset disabled={editingBusy} className="min-w-0 space-y-2">
                <label className="block space-y-1"><span className="text-muted-foreground">Name</span>
                  <Input className={fieldInput} required value={editing.settings.name}
                    onChange={(event) => updateDraft({ name: event.target.value })} />
                </label>
                <div className="space-y-1">
                  <p className="text-muted-foreground">Model</p>
                  {selectedProvider ? (
                    <SettingsChoice label="API model" value={editing.settings.model} searchable disabled={editingBusy} placeholder={editing.settings.model || "Choose a model"}
                      options={selectedProvider.models.map((model) => ({ id: model.id, label: model.name }))}
                      onChange={(model) => updateDraft({ model })} />
                  ) : (
                    <Input aria-label="Model ID" className={fieldInput} required value={editing.settings.model}
                      onChange={(event) => updateDraft({ model: event.target.value })} />
                  )}
                </div>
                <label className="block space-y-1"><span className="text-muted-foreground">Base URL</span>
                  <Input className={fieldInput} type="url" required={custom} value={editing.settings.baseUrl ?? ""}
                    placeholder="Use provider default" onChange={(event) => updateDraft({ baseUrl: event.target.value })} />
                </label>
                {hasEndpoint ? (
                  <label className="block space-y-1"><span className="text-muted-foreground">API key</span>
                    <Input className={fieldInput} type="password" autoComplete="off" value={key}
                      placeholder={hasKey ? "Saved in keychain" : "If required"} onChange={(event) => setKey(event.target.value)} />
                  </label>
                ) : <p className="text-muted-foreground">Uses OpenCode sign-in. Enter a base URL to save an API key in Ela.</p>}
            </fieldset>
            {editingId && hasKey && (
              <button type="button" disabled={editingBusy} className="text-muted-foreground underline" onClick={() => void run(async () => {
                await setProviderApiKey(editingId, null);
                setHasKey(false);
                toast.success("Saved API key cleared.");
              }, "Could not clear the API key.")}>Clear saved key</button>
            )}
            <div className="flex flex-wrap justify-end gap-1.5">
              <Button type="button" variant="ghost" size="xs" disabled={editingBusy} onClick={() => { setKey(""); setEditing(null); }}>Cancel</Button>
              <Button type="submit" size="xs" disabled={editingBusy || !testable}>
                {saving && <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />}
                {saving ? "Checking connection…" : "Save connection"}
              </Button>
            </div>
          </form>
        )}
    </section>
  );
}
