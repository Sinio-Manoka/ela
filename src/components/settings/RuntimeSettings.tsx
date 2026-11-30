import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AgentIcon } from "@/components/chat/AgentPicker";
import { EffortMeter } from "@/components/chat/EffortMeter";
import { SettingsChoice, settingsField } from "@/components/settings/SettingsChoice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AGENT_EFFORTS,
  backendMessage,
  defaultEffortKey,
  type AgentCatalog,
  type AgentSource,
} from "@/lib/agent-catalog";
import {
  installRuntime,
  probeRuntime,
  runtimeHasApiKey,
  setRuntimeApiKey,
  type AgentRuntime,
} from "@/lib/backend/agents";
import { setDefaultAgent, setDefaultEffort } from "@/lib/backend/providers";

const defaultModel = "$default";
const keyInput = "h-7 min-w-0 flex-1 rounded-md border-border/70 bg-background/60 px-2 text-xs md:text-xs";

/**
 * Claude Code in a third-party app needs an Anthropic API key, a Console login,
 * a cloud provider, or a Claude Enterprise plan; claude.ai Free/Pro/Max/Team
 * logins are refused by the adapter. Ela keeps its key in the OS vault.
 */
function ClaudeKey() {
  const [signedIn, setSignedIn] = useState<boolean | null | undefined>(undefined);
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    setSignedIn(undefined);
    try {
      const [probe, saved] = await Promise.all([probeRuntime("claude"), runtimeHasApiKey("claude")]);
      setSignedIn(probe.signedIn);
      setHasKey(saved);
    } catch (cause) {
      setSignedIn(null);
      toast.error("Could not check Claude sign-in.", { description: backendMessage(cause, "The check did not finish.") });
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  async function save(value: string | null) {
    setBusy(true);
    try {
      await setRuntimeApiKey("claude", value);
      setKey("");
      toast.success(value ? "Claude API key saved in the system keychain." : "Claude API key removed.");
      await check();
    } catch (cause) {
      toast.error("Could not update the Claude API key.", { description: backendMessage(cause, "The key was not changed.") });
    } finally {
      setBusy(false);
    }
  }

  const status = signedIn === undefined ? "Checking sign-in…"
    : signedIn ? hasKey ? "Signed in with the API key saved in Ela" : "Signed in through Claude Code"
    : signedIn === false ? "Not signed in. Run `claude auth login` with an Enterprise account, or add an Anthropic API key."
    : "Sign-in state unknown";
  return (
    <form className="space-y-1.5 rounded-md border border-border/60 p-2" onSubmit={(event) => {
      event.preventDefault();
      if (key.trim()) void save(key);
    }}>
      <p className="font-medium">Claude API key</p>
      <p className={signedIn === false ? "text-destructive" : "text-muted-foreground"}>{status}</p>
      <div className="flex gap-1.5">
        <Input aria-label="Anthropic API key" className={keyInput} type="password" autoComplete="off" value={key}
          placeholder={hasKey ? "Saved in keychain" : "sk-ant-…"} disabled={busy}
          onChange={(event) => setKey(event.target.value)} />
        <Button type="submit" size="xs" disabled={busy || !key.trim()}>
          {busy && <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />}Save
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Optional with a Claude Enterprise login. Otherwise create a key at console.anthropic.com; claude.ai Pro, Max and Team logins cannot be used by third-party apps.
      </p>
      {hasKey && (
        <button type="button" disabled={busy} className="text-muted-foreground underline"
          onClick={() => void save(null)}>Remove saved key</button>
      )}
    </form>
  );
}

export function RuntimeSettings({ catalog, onOpenProviders }: {
  catalog: AgentCatalog;
  onOpenProviders?: (id?: string) => void;
}) {
  const {
    sources,
    reload,
    loading,
    error,
    defaultSource,
    defaultModelId,
    defaultEfforts,
    runtimeModels,
    loadModels,
  } = catalog;
  const [installation, setInstallation] = useState<AgentRuntime | null>(null);
  const [saving, setSaving] = useState(false);
  const profile = defaultSource?.profile;
  const defaultRuntime = profile ? undefined : defaultSource?.runtime;
  const modelCatalog = defaultRuntime ? runtimeModels[defaultRuntime] : undefined;

  useEffect(() => {
    if (defaultRuntime) void loadModels(defaultRuntime);
  }, [defaultRuntime, loadModels]);

  useEffect(() => {
    if (modelCatalog?.error) toast.error("Could not load models.", { description: modelCatalog.error });
  }, [modelCatalog?.error]);

  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  async function chooseDefault(source: AgentSource, modelId: string | null) {
    setSaving(true);
    try {
      await setDefaultAgent({ runtime: source.runtime, providerId: source.profile?.id ?? null, modelId });
      await reload();
    } catch (cause) {
      toast.error(backendMessage(cause, "Could not save the new chat defaults."));
    } finally {
      setSaving(false);
    }
  }

  async function chooseDefaultEffort(effort: string) {
    if (!defaultSource) return;
    setSaving(true);
    try {
      await setDefaultEffort(
        defaultSource.runtime,
        defaultSource.profile?.id ?? null,
        effort,
      );
      await reload();
    } catch (cause) {
      toast.error(backendMessage(cause, "Could not save the default effort."));
    } finally {
      setSaving(false);
    }
  }

  const providerOptions = sources.filter((source) => source.available).map((source) => ({
    id: source.key,
    label: source.profile ? `${source.name} · API` : source.name,
    icon: <AgentIcon source={source} />,
  }));
  const modelOptions = [{ id: defaultModel, label: "Agent default" }, ...(modelCatalog?.models.map((model) => ({
    id: model.id, label: model.name,
  })) ?? [])];
  if (defaultModelId && !modelOptions.some((model) => model.id === defaultModelId)) {
    modelOptions.push({ id: defaultModelId, label: defaultModelId });
  }
  const effortKey = defaultSource ? defaultEffortKey(defaultSource) : null;
  const selectedEffort = effortKey ? defaultEfforts[effortKey] ?? "High" : "High";
  const effortOptions = AGENT_EFFORTS.map((effort, index) => ({
    id: effort,
    label: effort,
    icon: <EffortMeter count={AGENT_EFFORTS.length} level={index} />,
  }));

  async function setup(source: AgentSource) {
    setInstallation(source.runtime);
    try {
      await installRuntime(source.runtime);
      await reload();
      toast.success(`${source.name} is ready.`);
    } catch (cause) {
      toast.error(`Could not set up ${source.name}.`, { description: backendMessage(cause, "Setup did not finish.") });
    } finally {
      setInstallation(null);
    }
  }

  return (
    <div className="shrink-0 space-y-4 pb-4 text-xs">
      <section className="space-y-2">
        <h2 className="font-medium">New chat defaults</h2>
        <SettingsChoice label="Default provider" value={defaultSource?.key ?? ""} options={providerOptions}
          placeholder="No providers ready" disabled={saving} onChange={(id) => {
            const source = sources.find((item) => item.key === id);
            if (source && source.key !== defaultSource?.key) void chooseDefault(source, null);
          }} />
        <div className="space-y-1">
          <p className="text-muted-foreground">Default model</p>
          {profile ? (
            onOpenProviders ? (
              <button type="button" aria-label="Edit default provider model" className={settingsField}
                onClick={() => onOpenProviders(profile.id)}>
                <span className="min-w-0 flex-1 truncate text-left">{profile.model}</span>
                <span className="text-muted-foreground">Edit</span>
              </button>
            ) : <p className="truncate px-2" title={profile.model}>{profile.model}</p>
          ) : (
            <SettingsChoice label="Default model" value={defaultModelId ?? defaultModel} options={modelOptions}
              disabled={!defaultSource || saving} onChange={(id) => {
                if (defaultSource) void chooseDefault(defaultSource, id === defaultModel ? null : id);
              }} />
          )}
        </div>
        <div className="space-y-1">
          <SettingsChoice
            label="Default effort"
            value={selectedEffort}
            options={effortOptions}
            disabled={!defaultSource || saving}
            onChange={(effort) => void chooseDefaultEffort(effort)}
          />
          <p className="px-1 text-[11px] text-muted-foreground">
            Used for new chats with {defaultSource?.name ?? "the selected provider"}.
          </p>
        </div>
        {defaultRuntime && modelCatalog?.error && (
          <button type="button" className="text-muted-foreground underline" onClick={() => void loadModels(defaultRuntime, true)}>Reload models</button>
        )}
        {onOpenProviders && (
          <p className="text-muted-foreground">
            Add an API connection in{" "}
            <button type="button" className="underline hover:text-foreground" onClick={() => onOpenProviders()}>Providers</button>
            {" "}to use it as your chat default.
          </p>
        )}
      </section>
      <section className="space-y-2 border-t border-border/60 pt-3">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Local agents</h2>
        <button type="button" aria-label="Detect agents again" disabled={loading || installation !== null}
          onClick={() => void reload()} className="rounded p-1 text-muted-foreground hover:bg-accent">
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      {sources.filter((source) => !source.profile).map((source) => {
        const installing = installation === source.runtime;
        return (
          <div key={source.key} className="flex min-w-0 items-start gap-2 py-1">
            <AgentIcon source={source} />
            <div className="min-w-0 flex-1">
              <p className="truncate">{source.name}</p>
              <p className="text-[11px] text-muted-foreground">
                {source.available ? "Ready" : source.info?.needsAdapter ? "Installed · Connect to Ela" : "Not installed"}
              </p>
            </div>
            {!source.available && (
              <Button size="xs" variant="outline" disabled={installation !== null}
                onClick={() => void setup(source)}>
                {installing && <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />}
                {installing ? "Working…" : source.info?.needsAdapter ? "Connect" : "Install"}
              </Button>
            )}
          </div>
        );
      })}
      {sources.some((source) => !source.profile && source.runtime === "claude" && source.available) && <ClaudeKey />}
      </section>
    </div>
  );
}
