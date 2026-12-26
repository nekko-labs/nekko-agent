import React, { useEffect, useRef, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { openLink } from '../artifactLinks.js';
import { artifactKind } from '../artifactsIndex.js';
import { OWN_SERVER_URL, SHARE_GATE_TEXT, shareGate, type ShareGate } from '../artifactShare.js';
import {
  ShareError, createShare, forgetShare, isSharedText, refreshShare, setAccess, setPeople, shareDetail, shareLink, shareRecord, stopSharing, suggest,
  type Access, type Org, type Person, type Role, type ShareRecord, type Suggestion,
} from '../shareService.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { CopyIcon, LockIcon, UserIcon } from '../icons.js';
import { GfDownloadIcon, GfGlobeIcon, GfSendIcon } from '../gentleface-icons.js';
import { useStore } from '../store.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { saveArtifact, useDownloading } from './artifactDownload.js';
import { tx, useTexts } from '../texts.js';

const fileName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const toast = (kind: 'success' | 'error' | 'info', message: string, action?: { label: string; run: () => void }) =>
  (action ? useStore.getState().pushToast(kind, message, { action }) : useStore.getState().pushToast(kind, message));
const said = (e: unknown) => (e instanceof ShareError ? e.message : tx('Could not share: {error}', { error: (e as Error)?.message || tx('Nekko Cloud did not answer.') }));

/** The account's share state and email, read when a share surface needs it. */
async function readCloud(): Promise<{ gate: ShareGate; email: string | null }> {
  let cloud: CloudStatus | null = null;
  try { cloud = (await window.nekko.cloudStatus?.()) ?? null; } catch { /* treated as signed out */ }
  // A plan upgrade or rollout may have happened since the engine cached this account.
  if (cloud?.signedIn && shareGate(cloud) !== 'ready') {
    try { cloud = await window.nekko.cloudRefresh(); } catch { /* keep the cached restriction offline */ }
  }
  return { gate: shareGate(cloud), email: cloud?.signedIn ? cloud.account?.email ?? null : null };
}

/**
 * The file's one link. A shared file gives its share link, after bringing the
 * shared copy up to date; otherwise the https link that opens it in Nekko Agent
 * on your computers. `needs-share` is a file an account that shares has not
 * shared yet: the first Copy link opens Share instead of uploading.
 */
async function linkFor(path: string): Promise<string | 'needs-share'> {
  const rec = shareRecord(path);
  if (rec) {
    const fresh = await refreshShare(path).catch((e) => { toast('error', shareRecord(path) ? `${said(e)} ${tx('The link still opens the last shared copy.')}` : said(e)); return rec; });
    if (shareRecord(path)) return shareLink(fresh ?? rec);
  }
  return (await readCloud()).gate === 'ready' ? 'needs-share' : openLink(path);
}

/** Copies the file's one link; `onNeedsShare` opens Share for a file not shared yet. */
export async function copyArtifactLink(path: string, onNeedsShare?: () => void): Promise<void> {
  try {
    const link = await linkFor(path);
    if (link === 'needs-share' && onNeedsShare) { onNeedsShare(); return; }
    await copyLinkText(link === 'needs-share' ? openLink(path) : link);
  } catch {
    toast('error', tx('Could not copy the link.'));
  }
}

async function copyLinkText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('success', text.startsWith('https://nekkoagent.com/s/') ? tx('Link copied. Everyone with access can open it.') : tx('Link copied. It opens this file in Nekko Agent on your computers.'));
  } catch {
    toast('error', tx('Could not copy the link.'));
  }
}

export function DownloadButton({ path, text, remote }: { path: string; text?: string; remote?: string }) {
  return <button type="button" className="shrink-0 rounded-sm p-1 text-ink-soft hover:text-ink"
    title={tx('Download a copy of this file')} aria-label={tx('Download a copy')}
    disabled={useDownloading(path, remote)}
    onClick={() => void downloadCopy(path, text, remote)}>
    <GfDownloadIcon className="h-4 w-4" />
  </button>;
}

export async function downloadCopy(path: string, text?: string, remote?: string): Promise<void> {
  try {
    await saveArtifact(path, text, remote);
  } catch {
    toast('error', tx('Could not download this file.'));
  }
}

/** Who can open the file and its one link. */
export function SharePanel({ path, title, onClose }: { path: string; title?: string; onClose: () => void }) {
  const [cloud, setCloud] = useState<{ gate: ShareGate; email: string | null } | null>(null);
  useEffect(() => { void readCloud().then(setCloud); }, []);
  const name = title || fileName(path);
  return <div className="flex flex-col gap-5 p-3" data-share-panel onClick={(e) => e.stopPropagation()}>
    <p className="truncate text-sm font-semibold text-ink">{tx('Share “{name}”', { name })}</p>
    {cloud?.gate === 'ready'
      ? <ShareWithPeople path={path} name={name} email={cloud.email} onClose={onClose} />
      : <OnlyYou path={path} gate={cloud?.gate ?? null} onClose={onClose} />}
  </div>;
}

/** Sharing unavailable: the link opens the file in Nekko Agent on your own computers. */
function OnlyYou({ path, gate, onClose }: { path: string; gate: Exclude<ShareGate, 'ready'> | null; onClose: () => void }) {
  return <>
    <div className="flex flex-col gap-2">
      <p className="quiet-group-label-dense">{tx('General access')}</p>
      <AccessRow access="only-you" title={tx('Only you')} detail={tx('Opens in Nekko Agent on your computers')} />
    </div>
    {gate && <div className="flex items-center gap-3" data-share-gate={gate}>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-ink">{tx('Share with other people')}</p>
        <p className="text-2xs text-ink-faint">{SHARE_GATE_TEXT[gate]} <button type="button" className="underline" onClick={() => { onClose(); void window.nekko.openPath(OWN_SERVER_URL); }}>{tx('Your own server')}</button></p>
      </div>
      {gate !== 'unavailable' && <button type="button" className="btn shrink-0 py-1 text-xs" onClick={() => { onClose(); openSettingsGroup('account'); }}>
        {gate === 'sign-in' ? tx('Sign in') : tx('See plans')}
      </button>}
    </div>}
    <div className="flex justify-end">
      <button type="button" className="btn btn-primary gap-2 py-1 text-xs" data-share-copy onClick={() => { onClose(); void copyLinkText(openLink(path)); }}>
        <CopyIcon className="h-3.5 w-3.5" /> {tx('Copy link')}
      </button>
    </div>
  </>;
}

function AccessRow({ access, title, detail, children }: { access: string; title: React.ReactNode; detail: string; children?: React.ReactNode }) {
  const Icon = access === 'link' ? GfGlobeIcon : access === 'org' ? UserIcon : LockIcon;
  return <div className="flex min-h-8 items-center gap-2" data-share-access={access}>
    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon className="h-3.5 w-3.5" /></span>
    <div className="min-w-0 flex-1">
      <div className="text-xs font-medium text-ink">{title}</div>
      <p className="truncate text-2xs text-ink-faint">{detail}</p>
    </div>
    {children}
  </div>;
}

const initials = (p: { name: string | null; email: string }) =>
  (p.name ? p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('') : p.email.slice(0, 2)).toUpperCase();
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? tx('just now') : m < 60 ? tx('{n} min ago', { n: m }) : m < 1440 ? tx('{n} h ago', { n: Math.round(m / 60) }) : new Date(iso).toLocaleDateString();
};

type General = { feedback?: boolean; access: Access; linkRole: Role; orgId: string | null };

/** Pro and Team: people, general access, roles, Send and the one link. */
function ShareWithPeople({ path, name, email, onClose }: { path: string; name: string; email: string | null; onClose: () => void }) {
  const [rec, setRec] = useState<ShareRecord | null>(() => shareRecord(path));
  const [people, setList] = useState<Person[]>([]);
  const [unsent, setUnsent] = useState<string[]>([]);
  const [general, setGeneral] = useState<General>({ access: 'people', linkRole: 'viewer', orgId: null });
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void suggest('').then((r) => setOrgs(r.orgs)).catch(() => {});
    if (!rec) return;
    void shareDetail(rec.id).then((d) => {
      if (d.deletedAt) { forgetShare(path); setRec(null); return; }
      setList(d.people);
      setGeneral({ feedback: d.feedback, access: d.access, linkRole: d.linkRole, orgId: d.org?.id ?? null });
    }).catch((e) => setError(said(e)));
    // Opening Share brings the shared copy up to the file as it is now.
    void refreshShare(path).then((r) => r && setRec(r)).catch((e) => setError(said(e)));
  }, []);

  const act = async (label: string, run: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await run(); } catch (e) { setError(said(e)); } finally { setBusy(null); }
  };
  const ensure = async (): Promise<ShareRecord> => {
    if (rec) return rec;
    const made = await createShare(path, general);
    setRec(made);
    return made;
  };
  const roles = (list: Person[]) => list.map((p) => ({ email: p.email, role: p.role }));

  const add = (s: { email: string; name: string | null }) => {
    const address = s.email.trim().toLowerCase();
    if (!EMAIL.test(address) || address === email?.toLowerCase() || people.some((p) => p.email === address)) return;
    setList((l) => [...l, { email: address, name: s.name, role: 'viewer' }]);
    setUnsent((u) => [...u, address]);
  };
  // The server's list, then the people still waiting for Send: they get access and their email together.
  const sentNow = (sent: Person[], gone?: Person) => setList((l) => [...sent, ...l.filter((p) => p.email !== gone?.email && !sent.some((s) => s.email === p.email))]);
  const remove = (person: Person) => {
    const without = (l: Person[]) => l.filter((p) => p.email !== person.email);
    if (!rec || unsent.includes(person.email)) { setList(without); setUnsent((u) => u.filter((e) => e !== person.email)); return; }
    void act('people', async () => {
      sentNow((await setPeople(rec, roles(without(people.filter((p) => !unsent.includes(p.email)))))).people, person);
      toast('info', tx('{email} was removed.', { email: person.email }), { label: tx('Undo'), run: () => void (async () => {
        const now = (await shareDetail(rec.id)).people;
        sentNow((await setPeople(rec, roles([...without(now), person]))).people);
      })().catch(() => toast('error', tx('Could not add {email} back.', { email: person.email }))) });
    });
  };
  const changeGeneral = (next: General) => {
    const before = general;
    setGeneral(next);
    if (rec) void act('access', async () => { try { await setAccess(rec.id, next); } catch (e) { setGeneral(before); throw e; } });
  };
  // Someone still waiting for Send gets the role with their invite; anyone else has it at once.
  const changeRole = (person: Person, role: Role) => {
    const list = people.map((p) => (p.email === person.email ? { ...p, role } : p));
    if (!rec || unsent.includes(person.email)) { setList(list); return; }
    void act('people', async () => sentNow((await setPeople(rec, roles(list.filter((p) => !unsent.includes(p.email))))).people));
  };
  // Pictures are replaced whole and designs change by a new version, so nobody else edits them in place.
  const editable = isSharedText(fileName(path)) && artifactKind(path) !== 'design';
  const send = () => act('send', async () => {
    const r = await ensure();
    const d = await setPeople(r, roles(people), { title: name });
    setList(d.people);
    const n = unsent.length;
    setUnsent([]);
    toast(d.emailed === n ? 'success' : 'error', d.emailed === n ? n === 1 ? tx('Shared with {email}. They get an email with the link.', { email: unsent[0] }) : tx('Shared with {n} people. Each gets an email with the link.', { n })
      : n - (d.emailed ?? 0) === 1 ? tx('Shared, but 1 email did not go out. Copy the link and send it yourself.') : tx('Shared, but {n} emails did not go out. Copy the link and send it yourself.', { n: n - (d.emailed ?? 0) }));
  });
  const copy = () => act('copy', async () => {
    const r = rec ? (await refreshShare(path)) ?? rec : await ensure();
    // People added but not sent still get access; nobody is emailed.
    if (people.length && (!rec || unsent.length)) { setList((await setPeople(r, roles(people))).people); setUnsent([]); }
    await navigator.clipboard.writeText(shareLink(r));
    toast('success', tx('Link copied. Everyone with access can open it.'));
    onClose();
  });
  const stop = () => act('stop', async () => {
    const undo = await stopSharing(path);
    setRec(null);
    onClose();
    toast('info', tx('Stopped sharing. The link no longer opens.'), { label: tx('Undo'), run: () => void undo().catch(() => toast('error', tx('Could not share it again.'))) });
  });

  const org = orgs.find((o) => o.id === general.orgId) ?? orgs[0];
  const accessValue = general.access === 'org' ? `org:${general.orgId ?? org?.id}` : general.access;
  const accessDetail = general.access === 'link' ? (general.linkRole === 'editor' ? 'Editing needs the app and an account' : 'Anyone with the link. Hosted files require a verified email.')
    : general.access === 'org' ? `Signed in to Nekko Cloud as a member of ${orgs.find((o) => o.id === general.orgId)?.name ?? 'the organization'}`
    : 'Signed in to Nekko Cloud as an address above';
  return <>
    <PeopleField onAdd={add} disabled={!!busy} />
    <div className="flex flex-col gap-2">
      <p className="quiet-group-label-dense">{tx('Who can open it')}</p>
      <div className="flex min-h-8 items-center gap-2">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-2 text-2xs text-ink-soft">{email ? initials({ name: null, email }) : 'Y'}</span>
        <div className="min-w-0 flex-1"><p className="text-xs font-medium text-ink">{tx('You')}</p>{email && <p className="truncate text-2xs text-ink-faint">{email}</p>}</div>
        <span className="text-2xs text-ink-faint">{tx('Owner')}</span>
      </div>
      {people.map((p) => <div key={p.email} className="flex min-h-8 items-center gap-2" data-share-person={p.email}>
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-2 text-2xs text-ink-soft">{initials(p)}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-ink">{p.name ?? p.email}</p>
          <p className="truncate text-2xs text-ink-faint">{unsent.includes(p.email) ? tx('Not sent yet') : p.name ? p.email : p.openedAt ? tx('Opened {when}', { when: ago(p.openedAt) }) : tx('Hasn’t opened it yet')}</p>
        </div>
        <select className="quiet-field w-auto py-1 text-2xs" aria-label={tx('What {person} can do', { person: p.email })} value={p.role} disabled={!!busy}
          onChange={(e) => { if (e.target.value === 'remove') remove(p); else changeRole(p, e.target.value as Role); }}>
          <option value="viewer">{tx('Can view')}</option>
          {(editable || p.role === 'editor') && <option value="editor">{tx('Can edit')}</option>}
          <option value="remove">{tx('Remove')}</option>
        </select>
      </div>)}
    </div>
    <div className="flex flex-col gap-2">
      <p className="quiet-group-label-dense">{tx('General access')}</p>
      <AccessRow access={general.access} detail={accessDetail} title={
        <select className="quiet-field w-auto max-w-full py-1 text-xs font-medium" aria-label={tx('Who else can open it')} value={accessValue} disabled={!!busy}
          onChange={(e) => {
            const v = e.target.value;
            changeGeneral(v.startsWith('org:') ? { ...general, access: 'org', orgId: v.slice(4) } : { ...general, access: v as Access, orgId: null });
          }}>
          <option value="people">{tx('Only people added')}</option>
          {orgs.map((o) => <option key={o.id} value={`org:${o.id}`}>{tx('Anyone in {org}', { org: o.name })}</option>)}
          <option value="link">{tx('Anyone with the link')}</option>
        </select>
      }>
        {general.access !== 'people' && (editable || general.linkRole === 'editor'
          ? <select className="quiet-field w-auto py-1 text-2xs" aria-label={tx('What they can do')} data-share-link-role value={general.linkRole} disabled={!!busy}
            onChange={(e) => changeGeneral({ ...general, linkRole: e.target.value as Role })}>
            <option value="viewer">{tx('Can view')}</option>
            <option value="editor">{tx('Can edit')}</option>
          </select>
          : <span className="text-2xs text-ink-faint">{tx('Can view')}</span>)}
      </AccessRow>
    </div>
    <div className="flex items-center gap-2 text-xs text-ink">
      <label className="flex items-center gap-2"><input type="checkbox" data-allow-feedback disabled={!!busy}
        checked={!!general.feedback} onChange={e => {
          const next = { ...general, feedback: e.currentTarget.checked };
          if (!rec) return setGeneral(next);
          void act('feedback', async () => {
            const saved = await setAccess(rec.id, next);
            if (saved.feedback !== next.feedback) throw new ShareError(tx('This service does not support reviews yet.'));
            setGeneral(next);
          });
        }} />{tx('Allow feedback')}</label>
      {rec && general.feedback && <a className="ml-auto text-accent" href={shareLink(rec)} target="_blank" rel="noopener noreferrer">{tx('Open review')}</a>}
    </div>
    {error && <p className="text-2xs text-danger-text" role="alert" data-share-error>{error}</p>}
    <div className="flex items-center gap-2">
      <p className="min-w-0 flex-1 text-2xs text-ink-faint">
        {rec ? <>{tx('Shared copy updated {when}', { when: ago(rec.updatedAt) })} · <button type="button" className="text-danger-text" data-share-stop disabled={!!busy} onClick={stop}>{tx('Stop sharing')}</button></>
          : 'Encrypted in the app. The key is only in the link.'}
      </p>
      <button type="button" className={`btn ${unsent.length ? '' : 'btn-primary'} shrink-0 gap-2 py-1 text-xs`} data-share-copy disabled={!!busy} onClick={copy}>
        <CopyIcon className="h-3.5 w-3.5" /> {busy === 'copy' ? tx('Sharing…') : tx('Copy link')}
      </button>
      {unsent.length > 0 && <button type="button" className="btn btn-primary shrink-0 py-1 text-xs" data-share-send disabled={!!busy} onClick={send}>{busy === 'send' ? tx('Sending…') : tx('Send')}</button>}
    </div>
  </>;
}

/** Add people by email, with names from your organizations and past shares as you type. */
function PeopleField({ onAdd, disabled }: { onAdd: (s: { email: string; name: string | null }) => void; disabled: boolean }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<Suggestion[]>([]);
  const [at, setAt] = useState(0);
  const asked = useRef('');
  useEffect(() => {
    const q = text.trim();
    asked.current = q;
    if (q.length < 1) { setFound([]); return; }
    const t = setTimeout(() => {
      void suggest(q).then((r) => { if (asked.current === q) { setFound(r.people); setAt(0); } }).catch(() => setFound([]));
    }, 150);
    return () => clearTimeout(t);
  }, [text]);
  const pick = (s: { email: string; name: string | null }) => { onAdd(s); setText(''); setFound([]); };
  const typed = () => text.split(/[,\s]+/).filter(Boolean).forEach((email) => onAdd({ email, name: null }));
  return <div className="relative">
    <input className="quiet-field text-xs" placeholder={tx('Add people by name or email')} aria-label={tx('Add people by name or email')} value={text} disabled={disabled}
      role="combobox" aria-expanded={found.length > 0} aria-controls="share-suggestions" aria-autocomplete="list"
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' && found.length) { e.preventDefault(); setAt((i) => (i + 1) % found.length); }
        else if (e.key === 'ArrowUp' && found.length) { e.preventDefault(); setAt((i) => (i - 1 + found.length) % found.length); }
        else if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          if (found[at]) pick(found[at]); else { typed(); setText(''); setFound([]); }
        } else if (e.key === 'Escape' && (found.length || text)) { e.stopPropagation(); setFound([]); setText(''); }
      }} />
    {found.length > 0 && <div id="share-suggestions" role="listbox" className="card absolute inset-x-0 top-full z-10 mt-1 flex max-h-56 flex-col overflow-auto p-1 shadow-(--shadow-float)" data-share-suggestions>
      {found.map((s, i) => <button key={s.email} type="button" role="option" aria-selected={i === at}
        className={`flex items-center gap-2 rounded-lg px-2 py-1 text-left ${i === at ? 'bg-accent-soft' : ''}`}
        onMouseEnter={() => setAt(i)} onClick={() => pick(s)}>
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-2 text-2xs text-ink-soft">{initials(s)}</span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-xs font-medium ${i === at ? 'text-accent' : 'text-ink'}`}>{s.name ?? s.email}</span>
          <span className="block truncate text-2xs text-ink-faint">{s.name ? s.email : ''}{s.org ? `${s.name ? ' · ' : ''}${s.org}` : ''}</span>
        </span>
      </button>)}
    </div>}
  </div>;
}

/** Right-click menu for one artifact or design: Copy link, Share…, Open file, Download a copy. */
export function ArtifactMenu({ path, title, x, y, onClose }: { path: string; title?: string; x: number; y: number; onClose: () => void }) {
  useTexts();
  const [sharing, setSharing] = useState(false);
  const act = (fn: () => void) => () => { onClose(); fn(); };
  return <ContextMenu x={x} y={y} onClose={onClose} wide={sharing}>
    {/* The menu is portaled, but its clicks still bubble through React to a card that opens on click. */}
    <div onClick={(e) => e.stopPropagation()} data-artifact-menu>
      {sharing ? <SharePanel path={path} title={title} onClose={onClose} /> : <>
        {/* The first Copy link on a file an account that shares hasn't shared opens Share here. */}
        <ContextAction onClick={() => {
          let opened = false;
          void copyArtifactLink(path, () => { opened = true; setSharing(true); }).then(() => { if (!opened) onClose(); });
        }}>{tx('Copy link')}</ContextAction>
        <ContextAction onClick={() => setSharing(true)}>{tx('Share…')}</ContextAction>
        <div className="quiet-rule my-1" />
        <ContextAction onClick={act(() => void window.nekko.openPath(path))}>{tx('Open file')}</ContextAction>
        <ContextAction onClick={act(() => void downloadCopy(path))}>{tx('Download a copy')}</ContextAction>
      </>}
    </div>
  </ContextMenu>;
}

/** A right-click handler and the menu it opens, for a surface that shows `path`. */
export function useArtifactMenu(path: string | null | undefined, title?: string) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const onContextMenu = (e: React.MouseEvent) => {
    if (!path) return;
    e.preventDefault();
    e.stopPropagation();
    setAt({ x: e.clientX, y: e.clientY });
  };
  const menu = path && at ? <ArtifactMenu path={path} title={title} x={at.x} y={at.y} onClose={() => setAt(null)} /> : null;
  return { onContextMenu, menu };
}

/** Where a panel opened from a button sits: under it, right-aligned. */
const below = (el: HTMLElement | null) => {
  const r = el?.getBoundingClientRect();
  return r ? { x: r.right - 400, y: r.bottom + 6 } : null;
};

/** One primary action for cards, standalone previews and the Library header. */
export function CopyLinkButton({ path, disabled = false }: { path: string; className?: string; disabled?: boolean; icon?: boolean }) {
  return <ShareButton path={path} disabled={disabled} />;
}

export function ShareButton({ path, title, disabled }: { path: string; title?: string; disabled?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return <>
    <button ref={ref} type="button" disabled={disabled} className="btn btn-primary shrink-0 gap-2 py-1 text-xs" data-share-open aria-expanded={!!at} onClick={e => { e.stopPropagation(); setAt(at ? null : below(ref.current)); }}>
      <GfSendIcon className="h-4 w-4" /> {tx('Share')}
    </button>
    {at && <ContextMenu x={at.x} y={at.y} onClose={() => setAt(null)} wide>
      <SharePanel path={path} title={title} onClose={() => setAt(null)} />
    </ContextMenu>}
  </>;
}
