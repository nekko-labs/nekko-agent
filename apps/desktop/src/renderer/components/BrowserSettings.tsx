import { useEffect, useState } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { Toggle } from './primitives/Toggle.js';
import { SettingRow, SettingsSection } from './SettingsSection.js';

type Update = (patch: Partial<AppSettings>) => unknown;

/** What someone typed as a site, as a plain host (`https://www.Fly.io/x` is `fly.io`), or null when it is not one. */
export function siteFromInput(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) && host.length <= 253 ? host : null;
}

/** The setting after a site is added to, or taken off, the never-use list. */
export function blockedSites(current: readonly string[] | undefined, site: string, blocked: boolean): string[] {
  const rest = (current ?? []).filter((s) => s !== site);
  return blocked ? [...rest, site].sort().slice(0, 200) : rest;
}

/** The download choices after one "always from this site" is taken back. */
export function withoutDownloadSite(current: AppSettings['webTaskDownloads'], site: string): NonNullable<AppSettings['webTaskDownloads']> {
  return { ...current, sites: (current?.sites ?? []).filter((s) => s !== site) };
}

const rowButton = 'btn btn-outline h-7 px-3! py-0! text-xs! disabled:opacity-50';
const Host = ({ children }: { children: string }) => <span className="font-mono text-xs">{children}</span>;

/**
 * Settings > Browser: the agent's own browser for web tasks
 * (spec/agents/web-tasks.md). Which sites it is signed in to, signing out,
 * sites it may never use, and the standing download choices.
 */
export function BrowserSettings({ settings, update, api = window.nekko }: { settings: AppSettings; update: Update; /** The window shell's side; tests pass a fake. */ api?: Pick<typeof window.nekko, 'webTaskSites' | 'webTaskSignOut'> }) {
  const [sites, setSites] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const here = typeof api.webTaskSites === 'function' && typeof api.webTaskSignOut === 'function';
  const refresh = () => { if (here) void api.webTaskSites!().then(setSites, () => setSites([])); };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read once when the panel opens
  useEffect(refresh, []);

  const blocked = settings.webTaskBlockedSites ?? [];
  const downloads = settings.webTaskDownloads;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); }
    catch (e) { setError((e as Error).message || 'That did not work.'); }
    finally { setBusy(false); refresh(); }
  };
  const signOut = (site?: string) => act(() => api.webTaskSignOut!(site));
  const neverUse = (site: string) => act(async () => { await update({ webTaskBlockedSites: blockedSites(blocked, site, true) }); await api.webTaskSignOut!(site); });
  const typed = siteFromInput(draft);
  const addBlocked = () => { if (!typed) return; setDraft(''); void act(async () => { await update({ webTaskBlockedSites: blockedSites(blocked, typed, true) }); if (here) await api.webTaskSignOut!(typed); }); };

  return (
    <div className="flex flex-col gap-(--q-section)" data-browser-settings>
      <SettingsSection
        title="Signed-in sites"
        help="Nekko’s own browser keeps these sign-ins for web tasks. They stay on this computer and are never synced."
        actions={here && sites && sites.length > 0 ? <button type="button" className={rowButton} disabled={busy} onClick={() => void signOut()}>Sign out of all</button> : undefined}
      >
        {!here && <p className="mt-(--q-inline) text-xs text-ink-faint">Open Nekko Agent on the computer itself to see and change sign-ins.</p>}
        {here && sites === null && <p className="mt-(--q-inline) text-xs text-ink-faint">Loading…</p>}
        {here && sites?.length === 0 && <p className="mt-(--q-inline) text-xs text-ink-faint">Not signed in anywhere. A web task asks you to sign in when a site needs it.</p>}
        {here && sites?.map((site) => (
          <SettingRow key={site} data-signed-in-site={site} title={<Host>{site}</Host>} control={
            <span className="flex flex-wrap items-center gap-2">
              <button type="button" className={rowButton} disabled={busy} onClick={() => void signOut(site)}>Sign out</button>
              <button type="button" className={rowButton} disabled={busy} onClick={() => void neverUse(site)} title={`Sign out of ${site}, and stop every web task from using it.`}>Never use</button>
            </span>
          } />
        ))}
        {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
      </SettingsSection>

      <SettingsSection title="Never use" help="A web task cannot open these sites, and is not allowed to ask. A site covers its subdomains.">
        {blocked.map((site) => (
          <SettingRow key={site} data-blocked-site={site} title={<Host>{site}</Host>} control={<button type="button" className={rowButton} disabled={busy} onClick={() => void update({ webTaskBlockedSites: blockedSites(blocked, site, false) })}>Allow again</button>} />
        ))}
        <form className="mt-(--q-inline) flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); addBlocked(); }}>
          <input className="input h-7 w-64 max-w-full font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="example.com" aria-label="A site web tasks may never use" spellCheck={false} autoCapitalize="off" />
          <button type="submit" className={rowButton} disabled={busy || !typed || blocked.includes(typed ?? '')}>Add</button>
        </form>
      </SettingsSection>

      <SettingsSection title="Downloads" help="A web task asks before it keeps a file. Programs, installers, scripts and archives always ask, whatever is set here.">
        <SettingRow
          title="Save safe files without asking"
          detail="Documents, images and spreadsheets from a site of the task go straight to the chat’s folder."
          control={<Toggle label="Save safe files without asking" value={downloads?.safeFiles === true} onChange={(v) => void update({ webTaskDownloads: { ...downloads, safeFiles: v } })} />}
        />
        {(downloads?.sites ?? []).map((site) => (
          <SettingRow key={site} data-download-site={site} title={<Host>{site}</Host>} detail="Safe files from this site are saved without asking." control={<button type="button" className={rowButton} onClick={() => void update({ webTaskDownloads: withoutDownloadSite(downloads, site) })}>Ask again</button>} />
        ))}
      </SettingsSection>
    </div>
  );
}
