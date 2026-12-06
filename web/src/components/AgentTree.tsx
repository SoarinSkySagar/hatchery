import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_INFO } from '../data/rules';
import type { AgentRow, Role, Team } from '../data/types';
import { StatusChip, agentPath } from './bits';

interface Laid {
  agent: AgentRow;
  x: number;
  y: number;
  r: number;
  parent: Laid | null;
}

const GAP_X = 128;
const GAP_Y = 138;
const PAD = 64;
const RADIUS: Record<Role, number> = {
  root: 36, elder: 27, lead: 27, utility: 23, trader: 23,
  warden: 25, notary: 25, embassy: 27, gate: 21, scout: 21, purse: 21,
  desk: 29, intel: 25, researcher: 22, debater: 18,
};
const ORDER: Record<Role, number> = {
  root: 0, elder: 1, warden: 2, notary: 3, embassy: 4, desk: 5, lead: 5, intel: 6, researcher: 7, debater: 8, gate: 9, scout: 10, purse: 11, utility: 12, trader: 13,
};

/** Tidy tree layout: every leaf gets one column, a parent sits over its children. `top`: start there (a subtree). */
function layout(agents: AgentRow[], top?: string): { nodes: Laid[]; width: number; height: number } {
  const root = top ? agents.find((a) => a.name === top) : agents.find((a) => a.role === 'root');
  if (!root) return { nodes: [], width: 0, height: 0 };
  const kids = (name: string) =>
    agents
      .filter((a) => a.records.parent === name && a.name !== name)
      .sort((a, b) => ORDER[a.role] - ORDER[b.role] || a.label.localeCompare(b.label));
  const widthOf = (a: AgentRow): number => Math.max(1, kids(a.name).reduce((s, k) => s + widthOf(k), 0));
  const nodes: Laid[] = [];
  let maxDepth = 0;
  const place = (a: AgentRow, left: number, depth: number, parent: Laid | null) => {
    const w = widthOf(a);
    const node: Laid = { agent: a, x: PAD + (left + w / 2) * GAP_X, y: PAD + depth * GAP_Y, r: RADIUS[a.role], parent };
    nodes.push(node);
    maxDepth = Math.max(maxDepth, depth);
    let cursor = left;
    for (const k of kids(a.name)) {
      place(k, cursor, depth + 1, node);
      cursor += widthOf(k);
    }
  };
  place(root, 0, 0, null);
  return { nodes, width: PAD * 2 + widthOf(root) * GAP_X, height: PAD * 2 + maxDepth * GAP_Y + 30 };
}

function pipe(a: Laid, b: Laid) {
  const midY = a.y + (b.y - a.y) / 2;
  return `M${a.x} ${a.y + a.r} V${midY} H${b.x} V${b.y - b.r}`;
}

function Mark({ role, r }: { role: Role; r: number }) {
  const s = { stroke: 'var(--ink)', strokeWidth: 2.5, fill: 'none' } as const;
  switch (role) {
    case 'desk':
      return <rect x={-r * 0.34} y={-r * 0.34} width={r * 0.68} height={r * 0.68} rx={2} {...s} />;
    case 'intel':
    case 'researcher':
    case 'debater':
      return <path d={`M0 ${-r * 0.42} L${r * 0.4} ${r * 0.3} H${-r * 0.4} Z`} {...s} strokeLinejoin="round" />;
    case 'warden':
    case 'notary':
    case 'embassy':
    case 'gate':
    case 'scout':
    case 'purse':
      return (<><circle r={r * 0.36} {...s} /><circle r={r * 0.12} fill="var(--tag-deep)" /></>);
    case 'root':
      return (<><circle r={r * 0.5} {...s} /><circle r={r * 0.2} fill="var(--ink)" /></>);
    case 'elder':
      return (<><circle r={r * 0.4} {...s} /><circle r={r * 0.14} fill="var(--tag-deep)" /></>);
    case 'lead':
      return <circle r={r * 0.36} {...s} />;
    case 'utility':
      return <path d={`M0 ${-r * 0.42} L${r * 0.4} ${r * 0.3} H${-r * 0.4} Z`} {...s} strokeLinejoin="round" />;
    case 'trader':
      return <path d={`M0 ${-r * 0.44} L${r * 0.44} 0 L0 ${r * 0.44} L${-r * 0.44} 0 Z`} fill="var(--tag)" stroke="var(--ink)" strokeWidth="2" strokeLinejoin="round" />;
  }
}

/**
 * The tree drawn as tanks and pipes. `subtree`: draw from `rootName` down (any node, e.g. an ENS search result), with
 * no links into the dashboard's own tree; `caption` replaces the live note.
 */
export default function AgentTree({ agents, teams, rootName, live, subtree = false, caption }: { agents: AgentRow[]; teams: Team[]; rootName: string; live: boolean; subtree?: boolean; caption?: string }) {
  const [showPruned, setShowPruned] = useState(false);
  const [sel, setSel] = useState<string>(rootName);
  const figRef = useRef<HTMLElement>(null);

  // the top of a subtree stays drawn even when it is retired
  const visible = useMemo(() => agents.filter((a) => showPruned || a.status !== 'pruned' || (subtree && a.name === rootName)), [agents, showPruned, subtree, rootName]);
  const { nodes, width, height } = useMemo(() => layout(visible, subtree ? rootName : undefined), [visible, subtree, rootName]);
  // A wide tree scrolls sideways: start with the root in view
  useEffect(() => {
    const el = figRef.current;
    if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [width]);
  const byName = new Map(nodes.map((n) => [n.agent.name, n]));
  const prunedCount = agents.filter((a) => a.status === 'pruned' && !(subtree && a.name === rootName)).length;
  const node = byName.get(sel) ?? nodes[0];

  // Bred teams: a dashed arc from the parent team's lead to the child's lead
  const lineage = teams
    .filter((t) => t.parent)
    .map((t) => ({ from: byName.get(`${t.parent}.${rootName}`), to: byName.get(t.name) }))
    .filter((l): l is { from: Laid; to: Laid } => Boolean(l.from && l.to));

  function onKey(e: KeyboardEvent, name: string) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSel(name);
    }
  }

  if (!node) return <p className="muted">No agents yet.</p>;
  const info = ROLE_INFO[node.agent.role];
  const rec = node.agent.records;
  const team = teams.find((t) => t.label === node.agent.team);

  return (
    <div className="plan tree">
      <figure className="plan__figure tree__figure" ref={figRef}>
        <svg viewBox={`0 0 ${width} ${height}`} style={{ minWidth: width, width }} role="group" aria-label={`Agent tree under ${rootName}. Select an agent for details.`}>
          {nodes.filter((n) => n.parent).map((n) => (
            <path key={`p-${n.agent.name}`} d={pipe(n.parent!, n)} className="plan__pipe" data-status={n.agent.status} />
          ))}
          {lineage.map((l) => {
            const x1 = l.from.x, x2 = l.to.x, y = l.from.y - l.from.r - 4;
            return (
              <g key={`l-${l.to.agent.name}`}>
                <path d={`M${x1} ${y} Q${(x1 + x2) / 2} ${y - 38} ${x2} ${l.to.y - l.to.r - 4}`} className="tree__lineage" />
                <text x={(x1 + x2) / 2} y={y - 24} className="plan__zone plan__zone--tag" textAnchor="middle">bred</text>
              </g>
            );
          })}
          {nodes.map((n) => {
            const selected = n.agent.name === node.agent.name;
            return (
              <g
                key={n.agent.name}
                transform={`translate(${n.x} ${n.y})`}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`${ROLE_INFO[n.agent.role].title}, ${n.agent.name}, ${n.agent.status}`}
                className="plan__node tree__node"
                data-selected={selected}
                data-status={n.agent.status}
                onClick={() => setSel(n.agent.name)}
                onFocus={() => setSel(n.agent.name)}
                onKeyDown={(e) => onKey(e, n.agent.name)}
              >
                <circle r={n.r + 9} className="plan__halo" />
                <circle r={n.r} className="plan__tank" strokeDasharray={n.agent.role === 'elder' || n.agent.status === 'paused' ? '6 5' : undefined} />
                <circle r={n.r - 7} className="plan__water" />
                <Mark role={n.agent.role} r={n.r} />
                <text y={n.r + 22} className="plan__label">{n.agent.role === 'root' ? n.agent.name.split('.')[0] : n.agent.role === 'lead' ? n.agent.label : n.agent.label}</text>
                {n.agent.status === 'paused' && (
                  <text y={n.r + 40} className="plan__label tree__paused">paused</text>
                )}
              </g>
            );
          })}
        </svg>
        <figcaption className="plan__cap tree__cap">
          <span className="note"><span className="note__dot" /> {caption ?? (live ? 'Live: redrawn every 10 seconds. Select any tank.' : 'Tree not loaded. Select any tank.')}</span>
          {prunedCount > 0 && (
            <button type="button" className="seg__btn filters__btn" aria-pressed={showPruned} onClick={() => setShowPruned((v) => !v)}>
              {showPruned ? 'Hide' : 'Show'} {prunedCount} pruned
            </button>
          )}
        </figcaption>
      </figure>

      <aside className="plan__detail" aria-live="polite">
        <span className="tag">{info.title}</span>
        <h3 className="plan__title tree__name">{node.agent.name}</h3>
        <div className="chips">
          <StatusChip status={node.agent.status} />
          <span className="chip chip--plain">{node.agent.holds}</span>
        </div>
        <dl className="kv tree__kv">
          {rec.parent && (<div><dt>Parent</dt><dd className="mono">{rec.parent}</dd></div>)}
          {rec.generation !== undefined && (<div><dt>Generation</dt><dd className="mono">{rec.generation}</dd></div>)}
          {rec.limit && (<div><dt>Limit</dt><dd className="mono">{rec.limit}</dd></div>)}
          {rec.fitness && (<div><dt>Fitness</dt><dd className="mono">{rec.fitness}</dd></div>)}
          {team && team.parent && (<div><dt>Bred from</dt><dd className="mono">{team.parent}</dd></div>)}
        </dl>
        <div className="plan__lists">
          <div>
            <h4 className="plan__sub">Can</h4>
            <ul>{info.can.map((c) => (<li key={c}>{c}</li>))}</ul>
          </div>
          <div>
            <h4 className="plan__sub">Cannot</h4>
            <ul className="plan__cannot">{info.cannot.map((c) => (<li key={c}>{c}</li>))}</ul>
          </div>
        </div>
        {!subtree && (
          <div className="verify tree__links">
            <Link to={agentPath(node.agent.name, rootName)} className="btn btn--sm">Open profile</Link>
            {team && node.agent.role === 'lead' && <Link to={`/app/teams/${team.label}`} className="btn btn--ghost btn--sm">Open team</Link>}
          </div>
        )}
      </aside>
    </div>
  );
}
