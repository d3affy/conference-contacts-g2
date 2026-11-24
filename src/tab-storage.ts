// In-progress UI state belongs to the current tab and survives a WebView reload.
export function readTabState(key: string): string | null {
  try { return sessionStorage.getItem(key); }
  catch { return null; }
}

export function writeTabState(key: string, value: string | undefined) {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch { /* Continue with in-memory state when storage is unavailable. */ }
}
