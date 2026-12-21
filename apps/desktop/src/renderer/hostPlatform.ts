/**
 * The desktop shell's system (`process.platform`'s words: `darwin`, `win32`,
 * `linux`), or `undefined` outside the desktop shell (the Local Web UI).
 * Kept apart from `chrome.ts` so views can ask without pulling in the title bar.
 */
export const hostPlatform: string | undefined =
  typeof window === 'undefined' ? undefined : (window as unknown as { nekkoChrome?: { platform?: string } }).nekkoChrome?.platform;
