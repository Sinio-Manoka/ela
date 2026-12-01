interface CatalogModel {
  id: string;
  name: string;
  contextLimit?: number;
}

export interface CatalogProvider {
  id: string;
  name: string;
  endpoint: string | null;
  models: CatalogModel[];
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function endpoint(value: unknown): string | null {
  if (typeof value !== "string" || /[{}<>]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    return null;
  }
  return null;
}

let catalogRequest: Promise<CatalogProvider[]> | undefined;
let catalogExpires = 0;

export function loadProviderCatalog(): Promise<CatalogProvider[]> {
  if (!catalogRequest || Date.now() >= catalogExpires) {
    catalogExpires = Infinity;
    catalogRequest = fetchProviderCatalog().then((catalog) => {
      catalogExpires = Date.now() + 5 * 60 * 1000;
      return catalog;
    }).catch((error: unknown) => {
      catalogRequest = undefined;
      throw error;
    });
  }
  return catalogRequest;
}

async function fetchProviderCatalog(): Promise<CatalogProvider[]> {
  const response = await fetch("https://models.dev/api.json", {
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Could not load the provider catalog.");
  const data: unknown = await response.json();
  if (!record(data)) throw new Error("The provider catalog returned an unexpected response.");
  const providers = Object.entries(data).flatMap(([id, item]) => {
    if (!record(item) || typeof item.name !== "string" || !record(item.models)) return [];
    const models = Object.entries(item.models).flatMap(([modelId, model]) =>
      record(model) && model.status !== "deprecated"
        ? [{
            id: `${id}/${modelId}`, name: typeof model.name === "string" ? model.name : modelId,
            contextLimit: record(model.limit) && typeof model.limit.context === "number" &&
              Number.isSafeInteger(model.limit.context) && model.limit.context > 0 ? model.limit.context : undefined,
          }]
        : [],
    );
    if (!models.length) return [];
    return [{ id, name: item.name, endpoint: endpoint(item.api), models: models.sort((a, b) => a.name.localeCompare(b.name)) }];
  });
  if (!providers.length) throw new Error("The provider catalog is empty.");
  return providers.sort((a, b) => a.name.localeCompare(b.name));
}
