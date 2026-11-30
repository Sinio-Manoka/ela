const RECENT_LIMIT = 3;

export function recordRecentTheme(recent: string[], id: string): string[] {
  return [id, ...recent.filter((item) => item !== id)].slice(0, RECENT_LIMIT);
}

export function recentThemeIds(
  available: string[],
  active: string,
  recent: string[],
): string[] {
  const valid = new Set(available);
  return [...new Set([active, ...recent, ...available.slice().reverse()])]
    .filter((id) => valid.has(id))
    .slice(0, RECENT_LIMIT);
}
