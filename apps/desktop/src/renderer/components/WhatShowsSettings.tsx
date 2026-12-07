import React, { createContext, useContext, useRef, useState } from 'react';
import { SIMPLE_ITEMS, pieceChoice, pieceOn, simpleAreas, simpleShown, type SimpleChoices, type SimpleItem } from '@nekko-agent/shared';
import { resetChoices, setChoice, useSimpleChoices } from '../simpleMode.js';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { Toggle } from './primitives/Toggle.js';
import { EffortDial, RingDial } from './ModeViews.js';
import { BranchIcon, ChevronDownIcon, ControlPanelIcon, DiffIcon, FileIcon, FolderIcon, GlobeIcon, HandIcon, ListIcon, MoneyIcon, PencilIcon, PlusIcon, RobotIcon, SendIcon, ShieldIcon, SparkleIcon, TerminalIcon, ThoughtIcon, ToolStepIcon, WrenchIcon } from '../icons.js';

/*
 * Settings > Customize > What shows (decision 0144, spec
 * desktop/show-or-hide-each-piece): a sample chat beside one Show switch per
 * piece. Hovering or focusing a switch rings its piece in the sample (a hidden
 * one comes back as a dashed outline where it would sit); clicking a piece in
 * the sample takes you to its switch. Hidden pieces are gone from the sample,
 * so it reads as the chat will.
 */

/** The sample is a chat with changes, a PR, a local model and agents at work, so every piece has something to show. */
const SAMPLE_CONTEXT = { localModel: true, changes: true, pr: true, agents: true, computers: true, runners: true };

/** The groups the switches sit in, in the order the sample reads top to bottom. */
const CHAT_AREAS: Array<{ area: string; label: string }> = [
  { area: 'Chat · header', label: 'Header' },
  { area: 'Chat · conversation', label: 'Conversation' },
  { area: 'Chat · message box', label: 'Message box' },
];

type Ctx = { choices: SimpleChoices; hot: string | null; setHot: (id: string | null) => void; point: (id: string) => void };
const SampleCtx = createContext<Ctx>({ choices: {}, hot: null, setHot: () => {}, point: () => {} });

/** One piece of the sample chat, shown as the switch has it. */
function P({ id, block, className = '', children }: { id: string; block?: boolean; className?: string; children: React.ReactNode }) {
  const { choices, hot, setHot, point } = useContext(SampleCtx);
  const Tag = block ? 'div' : 'span';
  return (
    <Tag
      className={`ws-piece ${block ? 'ws-piece-block' : ''} ${className}`}
      data-piece={id}
      data-shown={simpleShown(id, choices, SAMPLE_CONTEXT)}
      data-hot={hot === id ? true : undefined}
      onMouseEnter={() => setHot(id)}
      onMouseLeave={() => setHot(null)}
      onClick={(e) => { e.stopPropagation(); point(id); }}
    >
      {children}
    </Tag>
  );
}

const Code = ({ children }: { children: React.ReactNode }) => <code className="ws-code">{children}</code>;

/** A chat as it looks on screen, built from the pieces the switches control. */
export function SampleChat() {
  return (
    <div className="ws-sample" aria-hidden="true" data-sample-chat>
      <div className="ws-head">
        <b className="ws-title">Fix the sign-in redirect</b>
        <P id="worktree" className="ws-chip"><BranchIcon className="h-3 w-3" /> sign-in-redirect</P>
        <span className="flex-1" />
        <P id="agent-monitor" className="ws-chip"><RobotIcon className="h-3 w-3" /> 2 agents</P>
        <P id="changes" className="ws-chip ws-chip-on">
          <DiffIcon className="h-3 w-3" />
          <P id="change-lines" className="ws-lines"><span className="text-success">+42</span><span className="text-danger">−7</span></P>
          3 files changed
        </P>
        <span className="ws-chip"><FileIcon className="h-3 w-3" /> Files</span>
        <P id="logs" className="ws-chip"><ListIcon className="h-3 w-3" /> Logs</P>
      </div>
      <P id="hardware" block className="ws-hardware">
        <RingDial pct={32} value="32%" label="CPU" size={30} />
        <RingDial pct={61} value="61%" label="Memory" size={30} />
        <RingDial pct={74} value="74%" label="GPU" size={30} />
        <span className="ws-loaded">1 model loaded</span>
      </P>
      <div className="ws-transcript">
        <div className="ws-user">After signing in, people land on the home page. Send them back to the page they were on.</div>
        <div className="ws-steps">
          <div className="ws-steps-head"><ChevronDownIcon className="h-3 w-3" /> Read 2 files, edited 2, ran the tests</div>
          <P id="thinking" block className="ws-step ws-thought"><ThoughtIcon className="h-3 w-3 shrink-0" /><span>The callback drops the page it was given, so every sign-in ends at /.</span></P>
          <div className="ws-step"><ToolStepIcon className="h-3 w-3 shrink-0" /><span>Read <Code>auth/callback.ts</Code></span></div>
          <div className="ws-step"><PencilIcon className="h-3 w-3 shrink-0" /><span>Edited <Code>auth/callback.ts</Code>, <Code>auth/session.ts</Code></span></div>
          <div className="ws-step"><TerminalIcon className="h-3 w-3 shrink-0" /><span>Ran <Code>npm test</Code>, 48 passed</span></div>
        </div>
        <p className="ws-reply">Fixed. Sign-in now remembers the page you started on and returns you there, or to the home page when there is none.</p>
        <P id="stats" block className="ws-stats">Opus 5.5 · 12.4k in · 860 out · 52 tok/s · 38s</P>
        <P id="pr-status" block className="ws-pr">
          <BranchIcon className="h-3.5 w-3.5 shrink-0 text-ink-soft" />
          <span className="min-w-0 truncate"><b>#482</b> Return to the page you came from after sign-in</span>
          <span className="ws-pr-ok"><span className="ws-dot" /> Checks passing</span>
        </P>
      </div>
      <div className="ws-composer-wrap">
        <P id="privacy" block className="ws-strip"><ShieldIcon className="h-3 w-3" /> Privacy Shield · 2 email addresses masked</P>
        <div className="ws-composer">
          <div className="ws-placeholder">Ask a follow-up</div>
          <div className="ws-row">
            <span className="ws-ctl"><PlusIcon className="h-3.5 w-3.5" /></span>
            <P id="asks" className="ws-ctl"><HandIcon className="h-3.5 w-3.5" /></P>
            <span className="flex-1" />
            <span className="ws-send"><SendIcon className="h-3.5 w-3.5" /></span>
          </div>
          <div className="ws-row ws-foot">
            <span className="ws-ctl"><FolderIcon className="h-3 w-3" /> web-app</span>
            <P id="mode" className="ws-ctl"><ControlPanelIcon className="h-3 w-3" /> Mode · Code</P>
            <span className="flex-1" />
            <P id="suggest" className="ws-ctl ws-tip"><SparkleIcon className="h-3 w-3" /> Name the page to return to</P>
          </div>
          <div className="ws-row ws-foot">
            <P id="model" className="ws-ctl">Claude Opus 5.5</P>
            <P id="effort" className="ws-ctl"><EffortDial index={2} count={4} size={14} /> High</P>
            <span className="flex-1" />
            <P id="context" className="ws-ctl">
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--surface-2)" strokeWidth="2" /><circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="8.3 34.6" transform="rotate(-90 7 7)" /></svg>
              <P id="context-count" className="ws-count">48k / 200k</P>
            </P>
          </div>
          <div className="ws-row">
            <P id="cost" className="ws-ctl"><MoneyIcon className="h-3 w-3" /> $0.42 · 31% of limit</P>
            <span className="flex-1" />
            <P id="tools" className="ws-ctl"><WrenchIcon className="h-3 w-3" /> Tools</P>
            <P id="tools" className="ws-ctl">MCP</P>
            <P id="internet" className="ws-ctl"><GlobeIcon className="h-3 w-3" /></P>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One switch, ringing its piece in the sample while hovered or focused. */
function PieceRow({ item }: { item: SimpleItem }) {
  const { choices, hot, setHot } = useContext(SampleCtx);
  return (
    <SettingRow
      className="ws-row-setting"
      data-piece-row={item.id}
      data-hot={hot === item.id ? true : undefined}
      onMouseEnter={() => setHot(item.id)}
      onMouseLeave={() => setHot(null)}
      onFocus={() => setHot(item.id)}
      onBlur={() => setHot(null)}
      title={item.label}
      detail={item.hint}
      control={<Toggle value={pieceOn(item.id, choices)} label={item.label} onChange={(on) => setChoice(item.id, pieceChoice(item, on))} />}
    />
  );
}

/** Settings > Customize > What shows. */
export function WhatShowsSettings() {
  const [choices] = useSimpleChoices();
  const [hot, setHot] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const areas = simpleAreas('desktop');
  const desktop = SIMPLE_ITEMS.filter((i) => i.platforms.includes('desktop'));
  const on = desktop.filter((i) => pieceOn(i.id, choices)).length;
  const point = (id: string) => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-piece-row="${id}"]`);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    row?.querySelector<HTMLElement>('[role="switch"]')?.focus({ preventScroll: true });
    setHot(id);
  };
  const elsewhere = areas.filter((a) => !CHAT_AREAS.some((c) => c.area === a.area));
  return (
    <SettingsSection
      id="what-shows"
      data-what-shows
      title="What shows"
      meta={<span className="text-xs text-ink-faint">{on} of {desktop.length} on</span>}
      help="Turn each piece on or off. One that is on still waits until it has something to say."
      actions={<button type="button" className="btn btn-ghost" disabled={Object.keys(choices).length === 0} onClick={resetChoices}>Reset to defaults</button>}
    >
      <SampleCtx.Provider value={{ choices, hot, setHot, point }}>
        <div className="ws-layout">
          <div className="ws-sample-col">
            <SampleChat />
            <p className="mt-(--q-inline) text-2xs text-ink-faint">A sample chat. Click a part to find its switch.</p>
          </div>
          <div ref={listRef} className="min-w-0">
            {CHAT_AREAS.map(({ area, label }) => {
              const items = areas.find((a) => a.area === area)?.items ?? [];
              return items.length > 0 && (
                <div key={area} className="ws-group" data-what-shows-area={area}>
                  <h4 className="quiet-group-label">{label}</h4>
                  {items.map((item) => <PieceRow key={item.id} item={item} />)}
                </div>
              );
            })}
          </div>
        </div>
        {elsewhere.length > 0 && (
          <div className="ws-group">
            <h4 className="quiet-group-label">Elsewhere in the app</h4>
            <div className="ws-elsewhere">
              {elsewhere.flatMap(({ items }) => items).map((item) => <PieceRow key={item.id} item={item} />)}
            </div>
          </div>
        )}
      </SampleCtx.Provider>
    </SettingsSection>
  );
}
