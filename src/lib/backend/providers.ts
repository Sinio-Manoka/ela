import { invoke } from "@tauri-apps/api/core";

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

export function saveProvider(settings: ProviderSettings, id: string | null = null) {
  return invoke<Provider>("save_provider", { id, settings });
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
