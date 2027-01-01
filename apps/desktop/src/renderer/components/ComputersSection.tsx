import { useEffect, useRef, useState } from 'react';
import { COMPUTER_ICONS, type ComputerLobbyEvent, type NearbyComputer, parsePairingLink, pairingLink, relayRoute, type ComputerState, type ComputerStatus, type NekkoApi } from '@nekko-agent/shared';
import { COMPUTER_ICON_GLYPHS } from '../icons.js';
import { activeProfile } from '../profiles.js';
import { useStore } from '../store.js';
import { ComputerGlyph } from './ComputerChip.js';
import { pairingAlts } from './RemoteAccess.js';
import { Toggle } from './primitives/Toggle.js';
import { StatusDot } from './primitives/index.js';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { tx } from '../texts.js';
import { NetworkAskNote, useNetworkAsk } from '../networkAsk.js';

const STATE_LABEL: Record<ComputerState, string> = {
  connecting: 'Connecting',
  online: 'Connected',
  offline: 'Offline',
  denied: 'Removed by that computer. Connect it again.',
  stale: "That computer's pairing changed. Connect it again.",
  update: 'Needs an update',
};

const STATE_COLOR: Record<ComputerState, string> = {
  connecting: 'var(--warning)',
  online: 'var(--success)',
  offline: 'var(--ink-faint)',
  denied: 'var(--danger)',
  stale: 'var(--danger)',
  update: 'var(--warning)',
};

const ROUTE_LABEL: Record<string, string> = { lan: 'on this network', tailscale: 'over Tailscale', internet: 'over the relay', loopback: 'on this computer' };

/** A computer's line under its name: its state, how it is reached, and what it allows. */
export function computerDetail(c: ComputerStatus): string {
  const route = c.state === 'online' && c.route ? ` ${ROUTE_LABEL[relayRoute(c.route)] ?? ''}` : '';
  const watching = c.state === 'online' && !c.change ? `. ${c.name} allows watching only.` : '';
  // Opened from an organization's list with your account's keys: not paired, and not kept after a restart.
  const fleet = c.account ? '. From your Nekko Cloud account' : c.fleet ? '. Opened from your organization' : '';
  return `${STATE_LABEL[c.state]}${route}${watching}${fleet}`;
}

/** The link that lets another computer connect here, or why there can't be one yet. */
export async function computerLink(api: Pick<NekkoApi, 'getRemoteStatus' | 'getRemotePairing' | 'startComputerPairing' | 'localRelayStatus'>): Promise<{ link: string } | { note: string }> {
  const status = await api.getRemoteStatus();
  const pairing = status.enabled ? await api.getRemotePairing() : null;
  if (!pairing) return { note: 'Set up Phone pairing first: it chooses how other devices reach this computer.' };
  const grant = await api.startComputerPairing();
  const local = await api.localRelayStatus().catch(() => null);
  return { link: pairingLink('nekko-agent-pair:', { ...pairing, pair: grant.code, alts: pairingAlts(pairing.relayUrl, local) }) };
}

/** Pick a computer's icon. Shows only if one is set: there is no default. */
function IconPicker({ icon, label, onPick }: { icon?: string; label: string; onPick: (icon: string) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (next: string) => { setOpen(false); onPick(next); };
  return (
    <span className="relative shrink-0">
      <button className="btn btn-ghost h-7 w-7 p-0" aria-label={`Icon for ${label}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon ? <ComputerGlyph icon={icon} className="h-4 w-4" /> : <span className="text-2xs text-ink-faint">Icon</span>}
      </button>
      {open && (
        <div role="menu" className="quiet-popover absolute left-0 top-8 z-10 w-56 p-2" data-icon-picker>
          <div className="grid grid-cols-6 gap-1">
            {COMPUTER_ICONS.map((id) => {
              const Glyph = COMPUTER_ICON_GLYPHS[id];
              return <button key={id} role="menuitem" title={id} aria-label={id} className={`btn btn-ghost h-8 w-8 p-0 ${icon === id ? 'bg-accent-soft text-accent' : ''}`} onClick={() => pick(id)}><Glyph className="h-4 w-4" /></button>;
            })}
          </div>
          <button role="menuitem" className="btn btn-ghost mt-(--q-tight) w-full py-1 text-xs" onClick={() => pick('')}>No icon</button>
        </div>
      )}
    </span>
  );
}

/** Settings > Phone and computers: the computers this one reaches, and the link that lets another reach it. */
export function ComputersSection() {
  const [listed, setComputers] = useState<ComputerStatus[]>([]);
  // The active profile's computers: each profile connects its own (decision 0131).
  const profileId = useStore((s) => activeProfile(s.settings).id);
  const computers = listed.filter((c) => !c.profileId || c.profileId === profileId);
  const machineIcon = useStore((s) => s.settings?.machineIcon);
  const refreshSettings = useStore((s) => s.refreshSettings);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [link, setLink] = useState('');
  const [linkNote, setLinkNote] = useState<string | null>(null);
  // Pairing without pasting (CC8): computers here whose link is open, and the code being compared.
  const [nearby, setNearby] = useState<NearbyComputer[] | null>(null);
  const [joining, setJoining] = useState<{ name: string; code: string } | null>(null);
  // On this side: a computer on the network asking for the open link.
  const [asking, setAsking] = useState<{ name: string; code: string } | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => void window.nekko.listComputers().then((list) => live && setComputers(list)).catch(() => {});
    load();
    const off = window.nekko.onComputersUpdated(load);
    const offLobby = window.nekko.onComputerLobby((e: ComputerLobbyEvent) => {
      if (e.state === 'asking') return setAsking({ name: e.name, code: e.code });
      if (e.role === 'host') {
        setAsking(null);
        if (e.paired) setLinkNote('Paired. That computer can now connect here.');
        else if (e.error) setLinkNote(e.error);
        return;
      }
      setJoining(null);
      if (e.paired) { setAdding(false); setNearby(null); } else if (e.error) setError(e.error);
    });
    // The lobby asks here, so it closes with this page; a made link still works if pasted.
    return () => { live = false; off(); offLobby(); void window.nekko.closeComputerLobby().catch(() => {}); };
  }, []);

  const waitsForNetwork = useNetworkAsk((s) => s.waiting.includes('network-visibility'));
  const lookNearby = async () => {
    setNearby(null);
    setError(null);
    setNearby(await window.nekko.nearbyComputers().catch((e) => { setError(String((e as Error)?.message ?? e)); return []; }));
  };
  // Answered: look now, since the search before it found nothing by design.
  const waited = useRef(false);
  useEffect(() => {
    if (waited.current && !waitsForNetwork && adding) void lookNearby();
    waited.current = waitsForNetwork;
  }, [waitsForNetwork, adding]);

  const join = async (found: NearbyComputer) => {
    setError(null);
    try {
      const { code } = await window.nekko.joinComputerLobby(found);
      setJoining({ name: found.name, code });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const add = async () => {
    const parsed = parsePairingLink(paste);
    if (!parsed) return setError("That doesn't look like a pairing link.");
    setBusy(true);
    setError(null);
    try {
      await window.nekko.pairComputer(parsed);
      setPaste('');
      setAdding(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const forget = async (c: ComputerStatus) => {
    const ask = c.fleet
      ? `Disconnect ${c.name}? Its agents leave this computer's list and keep running there. You can open it again from your organization.`
      : `Remove ${c.name}? Its agents leave this computer's list. They keep running there.`;
    if (!confirm(ask)) return;
    setComputers(await window.nekko.forgetComputer(c.id));
  };

  const setIcon = async (c: ComputerStatus, icon: string) => {
    try {
      setComputers(await window.nekko.setComputerIcon(c.id, icon));
    } catch (e) {
      useStore.getState().pushToast('error', `${c.name} didn't take that: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const rename = async (id: string) => {
    if (renameText.trim()) setComputers(await window.nekko.renameComputer(id, renameText.trim()));
    setRenaming(null);
  };

  const makeLink = async () => {
    const made = await computerLink(window.nekko);
    setLinkNote('note' in made ? made.note : null);
    setLink('link' in made ? made.link : '');
    const parsed = 'link' in made ? parsePairingLink(made.link) : null;
    // Best effort: the link works pasted even when no lobby opens.
    if (parsed) void window.nekko.openComputerLobby(parsed).catch(() => {});
  };

  return (
    <SettingsSection
      title={tx('Computers')}
      help="See and run agents on your other computers from here. Each one stays on its own machine, with its own files, models and accounts."
      actions={<button className="btn btn-primary py-1 text-xs" onClick={() => { if (!adding) void lookNearby(); setAdding(!adding); setError(null); }}>Add a computer</button>}
    >

      {adding && (
        <div className="mt-(--q-group)">
          <label className="block text-sm font-medium" htmlFor="computer-link">On the other computer, open Settings, Computers, and make a link. Paste it here.</label>
          <div className="mt-(--q-inline) flex gap-2">
            <input id="computer-link" className="quiet-field min-w-0 flex-1 py-1.5 text-sm" placeholder="nekko-agent-pair:?relay=…" value={paste} onChange={(e) => setPaste(e.target.value)} />
            <button className="btn btn-primary py-1 text-xs" onClick={() => void add()} disabled={busy || !paste.trim()}>{busy ? 'Connecting…' : 'Connect'}</button>
          </div>
          <div className="mt-(--q-group)" data-nearby>
            <div className="flex items-baseline gap-2">
              <h3 className="text-sm font-medium">On this network</h3>
              <button className="btn btn-ghost py-0.5 text-xs" onClick={() => void lookNearby()} disabled={nearby === null}>Look again</button>
            </div>
            {joining ? (
              <p className="mt-(--q-inline) text-sm" data-nearby-code>Check that {joining.name} shows <strong className="tabular-nums">{joining.code}</strong>, then tap Pair there.</p>
            ) : nearby === null ? (
              <p className="mt-(--q-inline) text-xs text-ink-faint">Looking…</p>
            ) : waitsForNetwork ? (
              <NetworkAskNote id="network-visibility" />
            ) : nearby.length === 0 ? (
              <p className="mt-(--q-inline) text-xs text-ink-faint">None found. On the other computer, open Settings, Computers, and make a link: while it works, that computer is listed here.</p>
            ) : (
              <ul className="-mx-2 mt-(--q-tight)">
                {nearby.map((n) => (
                  <li key={n.lobby} className="quiet-row min-h-(--q-row) gap-3 px-2! text-sm">
                    <span className="min-w-0 flex-1 truncate font-medium">{n.name}</span>
                    <button className="btn btn-ghost py-1 text-xs" onClick={() => void join(n)}>Connect</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
        </div>
      )}

      {computers.length > 0 && (
        <ul className="-mx-2 mt-(--q-group)">
          <li className="quiet-row min-h-(--q-row) gap-3 px-2! text-sm">
            <span aria-hidden className="h-2 w-2 shrink-0" />
            <IconPicker icon={machineIcon} label="this computer" onPick={(icon) => void window.nekko.updateSettings({ machineIcon: icon }).then(() => refreshSettings())} />
            <span className="min-w-0 flex-1 font-medium">This computer</span>
          </li>
          {computers.map((c) => (
            <li key={c.id} className="quiet-row min-h-(--q-row) gap-3 px-2! text-sm" data-quiet-row>
              <StatusDot color={STATE_COLOR[c.state]} />
              <IconPicker icon={c.icon} label={c.name} onPick={(icon) => void setIcon(c, icon)} />
              <div className="min-w-0 flex-1">
                {renaming === c.id ? (
                  <input
                    className="quiet-field max-w-[220px] py-1 text-xs"
                    aria-label={`Name for ${c.name}`}
                    autoFocus
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={() => void rename(c.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void rename(c.id); if (e.key === 'Escape') setRenaming(null); }}
                  />
                ) : c.account ? (
                  // Named by that computer itself: it follows whatever it is called there.
                  <span className="block truncate font-medium">{c.name}</span>
                ) : (
                  <button className="truncate text-left font-medium" title="Rename" onClick={() => { setRenaming(c.id); setRenameText(c.name); }}>{c.name}</button>
                )}
                <p className="mt-(--q-tight) truncate text-xs text-ink-faint">{computerDetail(c)}</p>
              </div>
              {/* An account computer is here while both are signed in; Remote access there, or account devices off, ends it. */}
              {!c.account && <button className="btn btn-quiet-danger" onClick={() => void forget(c)}>{c.fleet ? 'Disconnect' : 'Remove'}</button>}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-(--q-group)">
        <h3 className="text-sm font-medium">Let a computer connect to this one</h3>
        <p className="mt-(--q-tight) text-xs text-ink-faint">
          Connecting works one way. A computer that connects here can run agents here with no prompt for each change, and an agent in YOLO mode can do anything your account can. Only connect a computer you trust like this one.
        </p>
        <button className="btn btn-ghost mt-(--q-inline) py-1 text-xs" onClick={() => void makeLink()}>Make a link</button>
        {linkNote && <p className="mt-(--q-inline) text-xs text-ink-soft">{linkNote}</p>}
        {asking && (
          <div role="alertdialog" aria-label={`Pair ${asking.name}?`} className="mt-(--q-inline) rounded-lg bg-surface-2 p-3 text-sm" data-lobby-asking>
            <p>{asking.name} on this network wants to connect. Pair only if it shows <strong className="tabular-nums">{asking.code}</strong>.</p>
            <div className="mt-(--q-inline) flex gap-2">
              <button className="btn btn-primary py-1 text-xs" onClick={() => { setAsking(null); void window.nekko.answerComputerLobby(true); }}>Pair</button>
              <button className="btn btn-ghost py-1 text-xs" onClick={() => { setAsking(null); void window.nekko.answerComputerLobby(false); }}>Don't pair</button>
            </div>
          </div>
        )}
        {link && (
          <div className="mt-(--q-inline)">
            <code className="block break-all rounded-lg bg-surface-2 p-2 text-2xs">{link}</code>
            <button className="btn btn-ghost mt-(--q-inline) py-1 text-xs" onClick={() => void navigator.clipboard?.writeText(link)}>Copy</button>
            <p className="mt-(--q-tight) text-xs text-ink-faint">Works once, for 10 minutes. It holds this computer's keys, so keep it private. Meanwhile a computer on this network can also find this one under Add a computer, and you compare a code here.</p>
          </div>
        )}
      </div>
      <KeepAwakeSwitch />
    </SettingsSection>
  );
}

/**
 * *Keep this computer awake while agents run* (`keepAwakeWhileAgentsRun`): off
 * by default, and set only here, since it is this machine's battery.
 */
function KeepAwakeSwitch() {
  const on = useStore((s) => s.settings?.keepAwakeWhileAgentsRun === true);
  const set = (v: boolean) => {
    void window.nekko.updateSettings({ keepAwakeWhileAgentsRun: v })
      .then(() => useStore.getState().refreshSettings())
      .catch((e) => useStore.getState().pushToast('error', String(e)));
  };
  return (
    <SettingRow
      data-shot="keep-awake"
      className="mt-(--q-group)"
      title="Keep this computer awake while agents run"
      detail="While any agent runs here, this computer doesn't go to sleep on its own, so a run started from another computer or a phone carries on. Closing the lid still sleeps it."
      control={<Toggle value={on} onChange={set} label="Keep this computer awake while agents run" />}
    />
  );
}
