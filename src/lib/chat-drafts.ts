const prefix = "ela:composer-draft:v1:";
const providerModelPrefix = "ela:chat-provider-model:v1:";

export function loadComposerDraft(scopeId: string) {
  try {
    return localStorage.getItem(prefix + scopeId) ?? "";
  } catch {
    return "";
  }
}

export function saveComposerDraft(scopeId: string, text: string) {
  try {
    if (text) localStorage.setItem(prefix + scopeId, text);
    else localStorage.removeItem(prefix + scopeId);
  } catch {
    // The composer still works when webview storage is unavailable.
  }
}

export function loadChatProviderModel(providerId: string, configuredModel: string) {
  try {
    const stored = localStorage.getItem(providerModelPrefix + providerId);
    if (!stored) return configuredModel;
    const [previousDefault, model] = stored.split("\n");
    const providerPrefix = configuredModel.split("/")[0] + "/";
    return previousDefault === configuredModel && model?.startsWith(providerPrefix)
      ? model
      : configuredModel;
  } catch {
    return configuredModel;
  }
}

export function saveChatProviderModel(providerId: string, configuredModel: string, model: string) {
  try {
    localStorage.setItem(providerModelPrefix + providerId, `${configuredModel}\n${model}`);
  } catch {
    // A model override can still be saved on the chat itself.
  }
}
