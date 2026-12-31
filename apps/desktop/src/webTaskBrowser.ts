/** Settings > Browser asks the window shell about the browser that keeps web task sign-ins (spec/agents/web-tasks.md). */
export const WEB_TASK_SITES_CHANNEL = 'webTask:signedInSites';
export const WEB_TASK_SIGN_OUT_CHANNEL = 'webTask:signOut';

/** Most sites the list shows. */
export const MAX_LISTED_SITES = 200;

/**
 * The sites a cookie jar holds something for, as the person would name them:
 * no leading dot, no `www.`, no repeats, in order. A cookie says a site was
 * visited with the kept browser, which is what signing out clears.
 */
export function sitesOfCookies(cookies: ReadonlyArray<{ domain?: string }>): string[] {
  const hosts = new Set<string>();
  for (const c of cookies) {
    const host = (c.domain ?? '').toLowerCase().replace(/^\./, '').replace(/^www\./, '');
    if (host && /^[a-z0-9.-]+$/.test(host)) hosts.add(host);
  }
  return [...hosts].sort().slice(0, MAX_LISTED_SITES);
}

/** A site as Settings may send it: a plain host, or nothing for every site. */
export function siteArgument(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || raw.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(raw)) throw new Error('Not a site.');
  return raw;
}
