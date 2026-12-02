/**
 * Single source of truth for the extension's permission surface.
 *
 * The lead-magnet panel must never read tabs, history, the clipboard, or the
 * active page, and must never request a broad host permission. These are the
 * only values `wxt.config.ts` is allowed to use, and the tests audit both this
 * contract and the built `manifest.json` against it.
 */
export const MANIFEST_PERMISSIONS = ["sidePanel"] as const;

/**
 * Browser permissions the lead magnet is never allowed to request. Pinned in
 * the manifest audit so a future "helpful" addition (e.g. active-tab capture)
 * cannot land without a failing test.
 */
export const FORBIDDEN_PERMISSIONS = [
  "tabs",
  "activeTab",
  "history",
  "scripting",
  "clipboardRead",
  "clipboardWrite",
  "downloads",
  "webRequest",
  "webNavigation",
  "bookmarks",
  "cookies",
  "management",
  "notifications",
  "privacy",
  "proxy",
  "topSites",
  "browsingData",
  "contentSettings",
  "geolocation",
  "identity",
  "unlimitedStorage",
] as const;

/** Host match patterns the lead magnet is never allowed to request. */
export const FORBIDDEN_HOSTS = [
  "<all_urls>",
  "*://*/*",
  "http://*/*",
  "https://*/*",
] as const;
