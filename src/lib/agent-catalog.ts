import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";

import {
  agentRuntimeLabels,
  listRuntimeModels,
  runtimeInventory,
  type AgentRuntime,
  type RuntimeInfo,
  type RuntimeModel,
} from "./backend/agents";
import { listProviders, type Provider, type ProviderCatalog } from "./backend/providers";

export interface AgentSource {
  key: string;
  runtime: AgentRuntime;
  name: string;
  info?: RuntimeInfo;
  profile?: Provider;
  available: boolean;
}

interface RuntimeCatalog {
  models: RuntimeModel[];
  loading: boolean;
  error?: string;
}

const emptyProviders: ProviderCatalog = {
  providers: [],
  selectedProviderId: null,
  defaultEfforts: {},
};

export const AGENT_EFFORTS = ["Low", "Medium", "High"] as const;

export function defaultEffortKey(source: AgentSource) {
  return source.profile
    ? `provider:${source.profile.id}`
    : `runtime:${source.runtime}`;
}

export function backendMessage(error: unknown, fallback: string) {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

export function useAgentCatalog() {
  const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([]);
  const [providers, setProviders] = useState(emptyProviders);
  const [runtimeModels, setRuntimeModels] = useState<Partial<Record<AgentRuntime, RuntimeCatalog>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requested = useRef(new Set<AgentRuntime>());

  const reload = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const [inventory, profiles] = await Promise.allSettled([runtimeInventory(), listProviders()]);
    if (inventory.status === "fulfilled") setRuntimes(inventory.value);
    if (profiles.status === "fulfilled") setProviders(profiles.value);
    setError(inventory.status === "rejected" || profiles.status === "rejected" ? "Could not load all providers." : "");
    setLoading(false);
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const loadModels = useCallback(async (kind: AgentRuntime, refresh = false) => {
    if (!refresh && requested.current.has(kind)) return;
    requested.current.add(kind);
    setRuntimeModels((previous) => ({
      ...previous, [kind]: { models: previous[kind]?.models ?? [], loading: true },
    }));
    try {
      const models = await listRuntimeModels(kind);
      setRuntimeModels((previous) => ({ ...previous, [kind]: { models, loading: false } }));
    } catch (cause) {
      setRuntimeModels((previous) => ({
        ...previous,
        [kind]: { models: previous[kind]?.models ?? [], loading: false, error: backendMessage(cause, "Could not load this agent’s models.") },
      }));
    }
  }, []);

  const sources: AgentSource[] = runtimes.map((info) => ({
    key: info.kind,
    runtime: info.kind,
    name: agentRuntimeLabels[info.kind],
    available: info.available,
    info,
  }));
  const openCode = runtimes.find((info) => info.kind === "openCode");
  for (const profile of providers.providers) {
    sources.push({
      key: profile.id, runtime: "openCode", name: profile.name,
      available: openCode?.available ?? false, profile, info: openCode,
    });
  }
  const preferredKey = providers.defaultAgent?.providerId ??
    providers.defaultAgent?.runtime ?? providers.selectedProviderId;
  const availableSources = sources.filter((source) => source.available);
  const preferredSource = availableSources.find((source) => source.key === preferredKey);
  const defaultSource = preferredSource ?? availableSources[0];
  const defaultModelId = preferredSource ? providers.defaultAgent?.modelId ?? null : null;

  return {
    sources,
    defaultSource,
    defaultModelId,
    defaultEfforts: providers.defaultEfforts,
    runtimeModels,
    reload,
    loadModels,
    loading,
    error,
  };
}

export type AgentCatalog = ReturnType<typeof useAgentCatalog>;
