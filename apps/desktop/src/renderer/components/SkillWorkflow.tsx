import React, { useEffect, useMemo, useState } from 'react';
import { layoutWorkflow, type LaidOutNode, type SkillNodeKind, type SkillWorkflow } from '@nekko-agent/shared';

/*
 * A skill's steps as a graph: the canvas with its explainer (a skill's page),
 * and the same graph at card size (the Marketplace grid).
 */

/** Per-node-kind visual identity for the workflow canvas. */
const KIND: Record<SkillNodeKind, { color: string; glyph: string; label: string }> = {
  trigger: { color: 'var(--warning)', glyph: '⚡', label: 'Trigger' },
  context: { color: 'var(--info)', glyph: '▤', label: 'Context' },
  agent: { color: 'var(--accent)', glyph: '✦', label: 'Agent' },
  tool: { color: 'var(--success)', glyph: '⚙', label: 'Tool' },
  decision: { color: 'var(--attention)', glyph: '◆', label: 'Decision' },
  loop: { color: 'var(--accent-2)', glyph: '↻', label: 'Loop' },
  output: { color: 'var(--ink-soft)', glyph: '✓', label: 'Output' },
};

/** What each node kind means, teaching copy for the explainer panel. */
const KIND_EXPLAIN: Record<SkillNodeKind, string> = {
  trigger: 'Where the run starts: the /command you type (plus any arguments) kicks the skill off.',
  context: 'Gathers what the agent needs before it reasons: files, diffs, search results, inputs.',
  agent: 'A model reasoning step: the agent reads what it has, thinks, and decides or writes something.',
  tool: 'A concrete action in the world: editing a file, running a command, calling git or an API.',
  decision: 'A branch: the agent checks a condition and the run follows the matching labelled arrow.',
  loop: 'A repeating step: work keeps cycling through here until a later check says it is done.',
  output: 'The deliverable: what you get back when the run finishes.',
};

/** Human notes about a node's branches and loops ("yes → Done", "loops back…"). */
function describeEdges(nodeId: string, workflow: SkillWorkflow): string[] {
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const notes: string[] = [];
  for (const e of workflow.edges) {
    if (e.from === nodeId) {
      const to = byId.get(e.to);
      if (!to) continue;
      if (e.back) notes.push(`${e.label ? `${e.label}: ` : ''}loops back to “${to.label}”`);
      else if (e.label) notes.push(`${e.label} → “${to.label}”`);
    } else if (e.to === nodeId && e.back) {
      const from = byId.get(e.from);
      if (from) notes.push(`repeats after “${from.label}”`);
    }
  }
  return notes;
}

/** The columns of a grid of skill cards, in the Marketplace and in Installed. */
export const SKILL_GRID = 'repeat(auto-fill, minmax(280px, 1fr))';

/** The workflow graph at card size: scaled down to fit the card, not interactive. */
export function MiniWorkflow({ workflow }: { workflow: SkillWorkflow }) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const scale = Math.min(1, 248 / layout.width, 96 / layout.height);
  return (
    <div className="overflow-hidden rounded-lg" style={{ width: layout.width * scale, height: layout.height * scale }} aria-hidden="true">
      <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: layout.width, height: layout.height }}>
        <WorkflowCanvas workflow={workflow} />
      </div>
    </div>
  );
}

/**
 * The workflow area: the node canvas plus a side panel that explains the graph.
 * With nothing selected the panel walks the steps in run order; clicking a node
 * (on the canvas or in the list) explains that step, its kind, and its branches.
 */
export function WorkflowExplainer({ workflow, children }: { workflow: SkillWorkflow; children?: React.ReactNode }) {
  const [selId, setSelId] = useState<string | null>(null);
  useEffect(() => setSelId(null), [workflow]);

  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const ordered = useMemo(
    () => [...layout.nodes].sort((a, b) => a.layer - b.layer || a.row - b.row),
    [layout],
  );
  const selNode = ordered.find((n) => n.id === selId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <p className="text-xs font-medium text-ink-soft">Workflow</p>
        <Legend />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 flex-1 overflow-auto p-6" style={{ background: 'var(--paper)' }}>
          <WorkflowCanvas workflow={workflow} selectedId={selId} onSelect={(id) => setSelId(id === selId ? null : id)} />
          {children}
        </div>

        {/* Explainer panel */}
        <aside className="w-72 shrink-0 overflow-y-auto border-l border-line p-4">
          {selNode ? (
            <div className="fade-in">
              <button className="text-2xs text-ink-faint hover:text-ink" onClick={() => setSelId(null)}>
                ← All steps
              </button>
              <div className="mt-2 flex items-center gap-2">
                <span className="text-base" style={{ color: KIND[selNode.kind].color }}>{KIND[selNode.kind].glyph}</span>
                <h3 className="text-sm font-semibold">{selNode.label}</h3>
              </div>
              <span
                className="mt-1 inline-block rounded-full px-2 py-0.5 text-2xs font-medium"
                style={{ background: 'var(--surface-2)', color: KIND[selNode.kind].color }}
              >
                {KIND[selNode.kind].label} step
              </span>
              {selNode.detail && <p className="mt-2 text-xs text-ink-soft">{selNode.detail}</p>}
              <p className="mt-3 text-xs leading-relaxed text-ink-faint">{KIND_EXPLAIN[selNode.kind]}</p>
              {describeEdges(selNode.id, workflow).length > 0 && (
                <div className="mt-3">
                  <p className="text-xs font-medium text-ink-soft">Where it goes</p>
                  <ul className="mt-1 space-y-1">
                    {describeEdges(selNode.id, workflow).map((n, i) => (
                      <li key={i} className="text-xs text-ink-soft">{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <div>
              <h3 className="text-xs font-medium text-ink-soft">How this skill runs</h3>
              <p className="mt-1 text-xs text-ink-faint">Click any step, here or on the canvas, to see what it does.</p>
              <ol className="mt-3 space-y-1">
                {ordered.map((n, i) => (
                  <li key={n.id}>
                    <button
                      className="flex w-full items-start gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-surface-2"
                      onClick={() => setSelId(n.id)}
                    >
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-2xs font-semibold text-white"
                        style={{ background: KIND[n.kind].color }}
                      >
                        {i + 1}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium">{n.label}</span>
                        <span className="block text-2xs text-ink-faint">
                          {n.detail || KIND[n.kind].label}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Legend() {
  const kinds: SkillNodeKind[] = ['trigger', 'context', 'agent', 'tool', 'decision', 'loop', 'output'];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {kinds.map((k) => (
        <span key={k} className="flex items-center gap-1 text-2xs text-ink-faint">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: KIND[k].color }} />
          {KIND[k].label}
        </span>
      ))}
    </div>
  );
}

/** n8n / Make-style node-graph rendering of a skill's workflow. */
function WorkflowCanvas({
  workflow,
  selectedId,
  onSelect,
}: {
  workflow: SkillWorkflow;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const { nodes, edges, width, height, nodeW, nodeH } = layout;
  const pos = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  return (
    <div
      className="relative"
      style={{
        width,
        height,
        minWidth: width,
        // Subtle dotted grid like a node-editor canvas.
        backgroundImage: 'radial-gradient(var(--line) 1px, transparent 1px)',
        backgroundSize: '16px 16px',
      }}
    >
      <svg width={width} height={height} className="absolute inset-0" style={{ overflow: 'visible' }}>
        <defs>
          <marker id="op-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="var(--ink-faint)" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          const { d, lx, ly } = edgePath(a, b, nodeW, nodeH, e.back);
          return (
            <g key={i}>
              <path
                d={d}
                fill="none"
                stroke="var(--ink-faint)"
                strokeWidth={1.5}
                strokeDasharray={e.back ? '4 4' : undefined}
                markerEnd="url(#op-arrow)"
                opacity={e.back ? 0.7 : 0.9}
              />
              {e.label && (
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  className="select-none"
                  style={{ fontSize: 10, fill: 'var(--ink-soft)' }}
                >
                  <tspan dy="-2" style={{ paintOrder: 'stroke' as const }}>
                    {e.label}
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {nodes.map((n) => (
        <NodeCard key={n.id} node={n} w={nodeW} h={nodeH} selected={selectedId === n.id} onSelect={onSelect} />
      ))}
    </div>
  );
}

function NodeCard({
  node, w, h, selected, onSelect,
}: {
  node: LaidOutNode; w: number; h: number; selected?: boolean; onSelect?: (id: string) => void;
}) {
  const k = KIND[node.kind];
  return (
    <button
      className="card absolute flex flex-col justify-center overflow-hidden px-3 py-2 text-left transition"
      style={{
        left: node.x,
        top: node.y,
        width: w,
        height: h,
        borderLeft: `3px solid ${k.color}`,
        cursor: onSelect ? 'pointer' : 'default',
        boxShadow: selected ? `0 0 0 2px ${k.color}` : undefined,
      }}
      title={node.detail}
      onClick={() => onSelect?.(node.id)}
    >
      <div className="flex items-center gap-2">
        <span style={{ color: k.color }}>{k.glyph}</span>
        <span className="truncate text-xs font-medium leading-tight">{node.label}</span>
      </div>
      {node.detail && <p className="mt-0.5 truncate text-2xs text-ink-faint">{node.detail}</p>}
    </button>
  );
}

/** Bezier path between two node boxes; forward edges go right, back edges loop under. */
function edgePath(a: LaidOutNode, b: LaidOutNode, w: number, h: number, back?: boolean) {
  if (back) {
    // Loop edge: leave the source's bottom, dip below, re-enter the target's bottom.
    const sx = a.x + w / 2;
    const sy = a.y + h;
    const tx = b.x + w / 2;
    const ty = b.y + h;
    const dip = Math.max(sy, ty) + 46;
    return {
      d: `M ${sx} ${sy} C ${sx} ${dip}, ${tx} ${dip}, ${tx} ${ty}`,
      lx: (sx + tx) / 2,
      ly: dip - 6,
    };
  }
  const sx = a.x + w;
  const sy = a.y + h / 2;
  const tx = b.x;
  const ty = b.y + h / 2;
  const dx = Math.max(28, (tx - sx) / 2);
  return {
    d: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`,
    lx: (sx + tx) / 2,
    ly: (sy + ty) / 2 - 4,
  };
}
