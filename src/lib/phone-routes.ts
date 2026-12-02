/**
 * The phone's own pages and files under /m. An account folder with one of these names can't live at /m/<name>: Next
 * matches the pages first, and the gateway answers `api`, `sw.js` and `ca.crt` itself.
 */
export const PHONE_PAGES: ReadonlySet<string> = new Set(["download", "history", "settings", "offline", "pair", "share", "api", "sw.js", "ca.crt"]);

/**
 * Where a phone opens an account. A folder named like a phone page (Next matches those first) is reached through the
 * Library page's `?account=` instead, so no account is ever hidden.
 */
export function albumHref(folder: string): string {
  return PHONE_PAGES.has(folder) ? `/m?account=${encodeURIComponent(folder)}` : `/m/${encodeURIComponent(folder)}`;
}
