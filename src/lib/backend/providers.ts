import { invoke } from "@tauri-apps/api/core";
import type { AgentRuntime } from "./agents";

export type ProviderKind = "openAi" | "anthropic" | "google" | "ollama" | "openAiCompatible" | "openCodeCatalog";

export interface ProviderSettings {
  kind: ProviderKind;
  name: string;
  model: string;
  baseUrl: string | null;
}

export interface Provider extends ProviderSettings {
  id: string;
}

export interface ProviderCatalog {
  selectedProviderId: string | null;
  providers: Provider[];
  defaultAgent?: AgentDefault | null;
  defaultEfforts: Record<string, string>;
}

export interface AgentDefault {
  runtime: AgentRuntime;
  providerId: string | null;
  modelId: string | null;
}

export function setDefaultAgent(selection: AgentDefault) {
  return invoke<void>("set_default_agent", { selection });
}

export function setDefaultEffort(runtime: AgentRuntime, providerId: string | null, effort: string) {
  return invoke<void>("set_default_effort", { runtime, providerId, effort });
}

export interface ProviderModel {
  id: string;
  providerId: string;
  modelId: string;
}

export function listProviderModels(workspaceId: string) {
  return invoke<ProviderModel[]>("list_provider_models", { workspaceId });
}

export function listProviders() {
  return invoke<ProviderCatalog>("list_providers");
}

export function saveProvider(settings: ProviderSettings, id: string | null, key: string | null) {
  return invoke<Provider>("save_provider", { id, settings, key });
}

export function selectProvider(id: string | null) {
  return invoke<void>("select_provider", { id });
}

export function removeProvider(id: string) {
  return invoke<void>("remove_provider", { id });
}

export function providerHasApiKey(id: string) {
  return invoke<boolean>("provider_has_api_key", { id });
}

export function setProviderApiKey(id: string, key: string | null) {
  return invoke<void>("set_provider_api_key", { id, key });
}
