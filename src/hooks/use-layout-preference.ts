import { useCallback, useMemo, useSyncExternalStore } from "react";

const prefix = "ela.layout.";
const localChange = "ela:layout-preference";
const fallbackValues = new Map<string, string | null>();

function readStorage(key: string) {
  if (fallbackValues.has(key)) return fallbackValues.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function readLayoutPreference(name: string) {
  return readStorage(prefix + name);
}

export function saveLayoutPreference(name: string, value: string | null) {
  const key = prefix + name;
  if (value === readStorage(key)) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    fallbackValues.delete(key);
  } catch {
    fallbackValues.set(key, value);
  }
  window.dispatchEvent(new CustomEvent(localChange, { detail: key }));
}

export function useLayoutPreference(name: string | null) {
  const key = name === null ? null : prefix + name;
  const read = useCallback(() => key === null ? null : readStorage(key), [key]);
  const subscribe = useCallback((notify: () => void) => {
    if (key === null) return () => {};
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) notify();
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify();
    };
    window.addEventListener(localChange, changed);
    window.addEventListener("storage", storageChanged);
    return () => {
      window.removeEventListener(localChange, changed);
      window.removeEventListener("storage", storageChanged);
    };
  }, [key]);
  const value = useSyncExternalStore(subscribe, read, () => null);
  const write = useCallback((next: string | null) => {
    if (name !== null) saveLayoutPreference(name, next);
  }, [name]);
  return [value, write] as const;
}

export function useLayoutNumber(name: string | null, defaultValue: number) {
  const [stored, save] = useLayoutPreference(name);
  const value = stored === null ? defaultValue : Number(stored);
  const write = useCallback((next: number) => save(String(next)), [save]);
  return [Number.isSafeInteger(value) && value >= 0 ? value : defaultValue, write] as const;
}

export function useProjectExpansion(tree: "knowledge" | "workspaces") {
  const [stored, save] = useLayoutPreference(`${tree}.expanded-projects`);
  const expanded = useMemo((): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(stored ?? "{}");
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // Fall back to the default tree expansion.
    }
    return {};
  }, [stored]);
  return {
    isExpanded(id: string, defaultOpen: boolean) {
      const value = expanded[id];
      return typeof value === "boolean" ? value : defaultOpen;
    },
    setExpanded(id: string, open: boolean) {
      save(JSON.stringify({ ...expanded, [id]: open }));
    },
  };
}
