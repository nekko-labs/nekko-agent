import { useCallback, useEffect, useState } from 'react';
import { relayHost, relayUrlProblem, relayVia, type CloudStatus, type LocalRelayStatus, type RemoteStatus } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { cloudAvailability, cloudRelayOffer, connectionName, MANAGED_RELAY_URL, SELF_HOST_DOCS } from '../RemoteAccess.js';
import { ChoiceList, SettingRow, SettingsLabel, SettingsSection } from '../SettingsSection.js';
import { StatusDot } from '../primitives/index.js';
import { openSettingsPage } from '../../settingsPage.js';
import { syncGlance } from './cloudGlance.js';

export type Hosting = 'cloud' | 'own';

/** Whose server carries remote access and Fleet now; null while remote access is off. */
export function hostingOf(remote: RemoteStatus | null): Hosting | null {
  if (!remote?.enabled || !remote.relayUrl) return null;
  return relayVia(remote.relayUrl) === 'cloud' ? 'cloud' : 'own';
}

/** The panel's line when folded. */
export const hostingLine = (remote: RemoteStatus | null, cloud: CloudStatus | null): string =>
  hostingOf(remote) === 'own' ? tx('Your own server') : hostingOf(remote) === 'cloud' || cloud?.signedIn ? 'Nekko Cloud' : tx('Not chosen');

export interface ServerViewProps {
  cloud: CloudStatus | null;
  remote: RemoteStatus | null;
  local: LocalRelayStatus | null;
  pick: Hosting | null;
  url: string;
  busy: boolean;
  problem: string;
  onPick: (h: Hosting) => void;
  onUrl: (url: string) => void;
  onConnectOwn: () => void;
  onUseCloud: () => void;
  onSignIn: () => void;
  /** Absent while plans are not on sale to this account. */
  onSeePlans?: () => void;
}

/** Settings > Account > Server: Nekko Cloud, or a relay of your own, and what each carries (#5763). */
export function ServerView(p: ServerViewProps) {
  useTexts();
  const now = hostingOf(p.remote);
  const pick = p.pick ?? now ?? (p.cloud?.signedIn ? 'cloud' : null);
  const relay = cloudAvailability(cloudRelayOffer(p.cloud));
  const where = !now ? tx('Off') : now === 'cloud' ? 'Nekko Cloud' : connectionName(p.remote!.relayUrl!, p.local) === 'Tailscale' ? tx('This computer, over Tailscale') : relayHost(p.remote!.relayUrl!);
  const sync = syncGlance(p.cloud);
  return (
    <SettingsSection bare title={tx('Server')} id="hosting" data-testid="server-panel">
      <ChoiceList<Hosting | ''> label={tx('Server')} value={pick ?? ''} onChange={(v) => v && p.onPick(v)} items={[
        { value: 'cloud', label: 'Nekko Cloud', detail: tx('We run it. Nothing to set up.') },
        { value: 'own', label: tx('Your own server'), detail: tx('You run the relay. Free, on hardware you control.') },
      ]} />

      {pick === 'cloud' && <>
        <SettingsLabel>Nekko Cloud</SettingsLabel>
        {p.cloud?.signedIn
          ? <SettingRow title={tx('Signed in as')} control={<span className="text-xs text-ink-soft">{p.cloud.account?.email}</span>} />
          : <SettingRow title={tx('Not signed in')} detail={tx('Sign in for Sync, and Fleet with a plan.')} control={<button type="button" className="btn btn-primary" onClick={p.onSignIn}>{tx('Sign up or sign in')}</button>} />}
        {p.cloud?.signedIn && now !== 'cloud' && (
          <SettingRow title="Nekko Cloud Relay" detail={relay === 'soon' ? tx('Coming soon. Until then, reach this computer over Tailscale or your own server.') : tx('Reach your computers from anywhere.')} data-testid="server-cloud-relay"
            control={relay === 'live' ? <button type="button" className="btn btn-primary" disabled={p.busy} onClick={p.onUseCloud}>{p.busy ? tx('Switching…') : tx('Use Nekko Cloud')}</button>
              : relay === 'upgrade' && p.onSeePlans ? <button type="button" className="btn" onClick={p.onSeePlans}>{tx('See plans')}</button> : undefined} />
        )}
      </>}

      {pick === 'own' && <>
        <SettingsLabel>{tx('Your server')}</SettingsLabel>
        {now === 'own' && <SettingRow title={where} control={
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-soft"><StatusDot tone={p.remote?.online ? 'success' : 'warning'} size={7} />{p.remote?.online ? tx('Connected') : p.remote?.error ? tx('Can’t connect') : tx('Connecting')}</span>
        } />}
        <form className="flex flex-wrap items-center gap-2 py-(--q-inline)" onSubmit={(e) => { e.preventDefault(); p.onConnectOwn(); }}>
          <label htmlFor="own-server-url" className="w-full text-sm font-medium">{now === 'own' ? tx('Change address') : tx('Address')}</label>
          <input id="own-server-url" className="quiet-field min-w-40 flex-1 py-1.5" placeholder="wss://relay.example.com" spellCheck={false} autoComplete="off" value={p.url} onChange={(e) => p.onUrl(e.target.value)} />
          <button type="submit" className={`btn ${now === 'own' ? '' : 'btn-primary'}`} disabled={p.busy || !p.url.trim()}>{p.busy ? tx('Connecting…') : tx('Connect')}</button>
        </form>
        <SettingRow title={tx('Setup guide')} detail={tx('Run the relay with one Docker command.')} control={<a className="btn" href={SELF_HOST_DOCS} target="_blank" rel="noreferrer">{tx('Open')}</a>} />
        <SettingRow title={tx('Use this computer')} detail={tx('Runs the relay here, over Tailscale.')} control={<button type="button" className="btn" onClick={() => openSettingsPage('phone')}>{tx('Set up')}</button>} />
      </>}
      {p.problem && <p role="alert" className="text-xs text-danger-text">{p.problem}</p>}

      <SettingsLabel>{tx('What runs where')}</SettingsLabel>
      <SettingRow title={tx('Remote access and Fleet')} control={<span className="text-xs text-ink-soft">{where}</span>} />
      <SettingRow title={tx('Sync')} detail={tx('Your own server can’t run Sync yet.')} control={<span className="text-xs text-ink-soft">{p.cloud?.signedIn && sync.text !== tx('Off') ? 'Nekko Cloud' : tx('Off')}</span>} />
    </SettingsSection>
  );
}

export function useRemoteStatus(): [RemoteStatus | null, (s: RemoteStatus) => void] {
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  useEffect(() => { let live = true; void window.nekko.getRemoteStatus?.()?.then((s) => { if (live) setRemote(s); }).catch(() => {}); return () => { live = false; }; }, []);
  return [remote, setRemote];
}

export function ServerPanel({ cloud, remote, setRemote, open, onSignIn, onSeePlans }: {
  cloud: CloudStatus | null; remote: RemoteStatus | null; setRemote: (s: RemoteStatus) => void; open: boolean; onSignIn: () => void; onSeePlans?: () => void;
}) {
  const [local, setLocal] = useState<LocalRelayStatus | null>(null);
  const [pick, setPick] = useState<Hosting | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  // Connecting takes a moment, and Phone and computers can change it: read again while the panel is open.
  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = () => {
      void window.nekko.getRemoteStatus?.()?.then((s) => { if (live) setRemote(s); }).catch(() => {});
      void window.nekko.localRelayStatus?.()?.then((s) => { if (live) setLocal(s); }).catch(() => {});
    };
    read();
    const t = setInterval(() => { if (document.visibilityState === 'visible') read(); }, 5000);
    return () => { live = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const connect = useCallback(async (to: string) => {
    const bad = relayUrlProblem(to);
    setProblem(bad ?? '');
    if (bad) return;
    // Phones carry the address they were paired with, so a move means pairing again.
    const phones = remote?.devices?.filter((d) => !d.revoked).length ?? 0;
    if (remote?.enabled && remote.relayUrl !== to && phones > 0
      && !window.confirm(tx('Switch servers? Paired phones keep the old address and need to pair again.'))) return;
    setBusy(true);
    try {
      setRemote(await window.nekko.enableRemote(to));
      setPick(null);
      setUrl('');
    } catch (e) {
      setProblem(String((e as Error)?.message ?? e).replace(/^Error:\s*/, ''));
    } finally { setBusy(false); }
  }, [remote, setRemote]);

  return <ServerView cloud={cloud} remote={remote} local={local} pick={pick} url={url} busy={busy} problem={problem}
    onPick={(h) => { setPick(h); setProblem(''); }} onUrl={setUrl} onConnectOwn={() => void connect(url.trim())} onUseCloud={() => void connect(MANAGED_RELAY_URL)}
    onSignIn={onSignIn} onSeePlans={onSeePlans} />;
}
