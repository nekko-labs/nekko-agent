import React from 'react';
import { msg, tx, useTexts } from '../../texts.js';
import './account.css';

const CAT = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';
function Cat({ x, y, scale, happy = false }: { x: number; y: number; scale: number; happy?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`} shapeRendering="crispEdges">
      <path d={CAT} className="invite-cat" />
      <path className="invite-cat-eyes" d={happy ? 'M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z' : 'M11 15H13V18H11Z M20 15H22V18H20Z'} />
      <path fill="var(--accent)" d="M15 20H17V21H15Z" />
    </g>
  );
}
const Line = ({ d, stroke = 'var(--ink-faint)', width = 3 }: { d: string; stroke?: string; width?: number }) => <path d={d} stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
const Tick = ({ x, y }: { x: number; y: number }) => <><circle cx={x} cy={y} r="13" fill="var(--accent)" /><Line d={`M${x - 5} ${y}L${x - 1} ${y + 4}L${x + 6} ${y - 4}`} stroke="var(--paper)" /></>;
const Laptop = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`} stroke="var(--line)">
    <rect x="8" width="84" height="56" rx="7" fill="var(--surface-2)" /><rect x="15" y="7" width="70" height="42" rx="3" fill="var(--paper)" stroke="none" /><path d="M0 58H100L94 67H6Z" fill="var(--surface-2)" />
  </g>
);
const Scene = ({ children }: { children: React.ReactNode }) => (
  <svg className="invite-art" viewBox="0 0 440 220" fill="none" aria-hidden="true"><rect x="28" y="28" width="384" height="168" rx="28" fill="var(--accent-soft)" /><path d="M66 176H374" stroke="var(--line)" strokeWidth="2" />{children}</svg>
);
const DOTS = { stroke: 'var(--accent)', strokeWidth: 2.5, strokeDasharray: '1 8', strokeLinecap: 'round' } as const;

export function SyncArtwork() {
  return (
    <Scene>
      <path d="M140 100C160 62 178 62 194 92M246 92C262 62 290 62 312 96" {...DOTS} />
      <Laptop x={56} y={109} /><Cat x={82} y={113} scale={1.5} />
      <g transform="translate(312 98)"><rect width="42" height="78" rx="9" fill="var(--surface-2)" stroke="var(--line)" /><rect x="5" y="6" width="32" height="66" rx="5" fill="var(--paper)" /></g>
      <Line d="M322 116H344M322 126H338M322 136H344M322 146H334" width={2.5} />
      <path d="M220 54L262 72V112C262 138 243 152 220 162C197 152 178 138 178 112V72Z" fill="var(--paper)" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" />
      <rect x="203" y="103" width="34" height="27" rx="6" fill="var(--accent)" /><path d="M210 103V94a10 10 0 0 1 20 0V103" stroke="var(--accent)" strokeWidth="4" /><circle cx="220" cy="116" r="3.5" fill="var(--paper)" />
      <Tick x={352} y={176} />
    </Scene>
  );
}

export function FleetArtwork() {
  return (
    <Scene>
      <path d="M196 92C160 58 128 74 112 104M220 88V64M244 92C284 58 316 74 330 96" {...DOTS} />
      <Laptop x={58} y={109} /><Line d="M81 126H112M81 135H101" />
      <rect x="296" y="98" width="72" height="78" rx="9" fill="var(--surface-2)" stroke="var(--line)" />
      {[108, 130, 152].map((y, i) => <g key={y}><rect x="304" y={y} width="56" height="16" rx="4" fill="var(--paper)" /><circle cx="313" cy={y + 8} r="3" fill={i === 2 ? 'var(--ink-faint)' : 'var(--success)'} /><Line d={`M324 ${y + 8}H350`} width={2.5} /></g>)}
      <rect x="184" y="34" width="72" height="30" rx="8" fill="var(--paper)" stroke="var(--line)" /><Line d="M196 45H226M196 54H216" />
      <path d="M238 42L233 50H238L236 57L244 48H239L241 42Z" fill="var(--accent)" />
      <Cat x={172} y={88} scale={3} happy /><Tick x={368} y={98} />
    </Scene>
  );
}

const INVITES = {
  sync: {
    Art: SyncArtwork, title: msg('Start here, finish anywhere'), lead: msg('Your chats, files and look on every device, locked so only you can open them.'),
    points: [[msg('Pick up anywhere'), msg('Begin on your computer, answer from your phone.')], [msg('Never start over'), msg('A new computer brings your chats back.')], [msg('Private by design'), msg('Encrypted here first. We can’t read it.')]],
    note: msg('Sync runs on Nekko Cloud. Your own server covers remote access and Fleet.'),
  },
  fleet: {
    Art: FleetArtwork, title: msg('Put every computer to work'), lead: msg('Send a chat to whichever computer is free, from wherever you are.'),
    points: [[msg('Use what you own'), msg('That spare PC can do the heavy work.')], [msg('Keep yours quick'), msg('Big jobs run somewhere else.')], [msg('Nobody interrupted'), msg('Fleet steps aside when someone sits down.')]],
    note: msg('With your own server, Fleet is free. You keep the relay running.'),
  },
} as const;

/** What Sync or Fleet would do for someone who has neither yet, and the three ways to start (#5763). */
export function CloudInvite({ kind, signedIn, onStart, onSignIn, onOwnServer }: {
  kind: keyof typeof INVITES; signedIn: boolean;
  /** Absent when signed in and plans are not on sale to this account yet. */
  onStart?: () => void; onSignIn: () => void; onOwnServer: () => void;
}) {
  useTexts();
  const { Art, title, lead, points, note } = INVITES[kind];
  return (
    <div className="cloud-invite" data-testid={`invite-${kind}`}>
      <Art />
      <h3>{tx(title)}</h3>
      <p>{tx(lead)}</p>
      <ul>{points.map(([head, text]) => <li key={head}><b>{tx(head)}</b><span>{tx(text)}</span></li>)}</ul>
      <div className="cloud-invite-actions">
        {onStart && <button type="button" className="btn btn-primary" onClick={onStart}>{signedIn ? tx('See plans') : tx('Start with Nekko Cloud')}</button>}
        {!signedIn && <button type="button" className="btn" onClick={onSignIn}>{tx('Sign in')}</button>}
        <button type="button" className="btn btn-quiet" onClick={onOwnServer}>{tx('Use your own server')}</button>
      </div>
      <small>{signedIn && !onStart ? `${tx('Part of Nekko Cloud Pro and Enterprise.')} ` : ''}{tx(note)}</small>
    </div>
  );
}
