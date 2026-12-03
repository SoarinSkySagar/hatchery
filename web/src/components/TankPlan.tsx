import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ROLE_INFO } from '../data/rules';
import type { Role } from '../data/demo';

interface PlanNode {
  id: string;
  role: Role;
  x: number;
  y: number;
  r: number;
  label: string;
}

const TEAM_X = [210, 480, 750];
const TEAM_LABEL = ['loan-guardian', 'news-desk', 'eth-desk'];

const NODES: PlanNode[] = [
  { id: 'root', role: 'root', x: 480, y: 66, r: 40, label: 'hatchery' },
  { id: 'elder', role: 'elder', x: 96, y: 66, r: 30, label: 'elder' },
  ...TEAM_X.flatMap<PlanNode>((x, i) => [
    { id: `lead-${i}`, role: 'lead', x, y: 238, r: 30, label: TEAM_LABEL[i] },
    { id: `util-${i}`, role: 'utility', x: x - 74, y: 410, r: 26, label: 'news.' },
    { id: `trader-${i}`, role: 'trader', x: x + 74, y: 410, r: 26, label: 'trader.' },
  ]),
];

function pipePath(a: PlanNode, b: PlanNode) {
  const midY = a.y + (b.y - a.y) / 2;
  return `M${a.x} ${a.y + a.r} V${midY} H${b.x} V${b.y - b.r}`;
}

function Mark({ role, r }: { role: Role; r: number }) {
  const s = { stroke: 'var(--ink)', strokeWidth: 2.5, fill: 'none' } as const;
  switch (role) {
    case 'root':
      return (
        <>
          <circle r={r * 0.5} {...s} />
          <circle r={r * 0.2} fill="var(--ink)" />
        </>
      );
    case 'elder':
      return (
        <>
          <circle r={r * 0.4} {...s} />
          <circle r={r * 0.14} fill="var(--tag-deep)" />
        </>
      );
    case 'lead':
      return <circle r={r * 0.36} {...s} />;
    case 'utility':
      return <path d={`M0 ${-r * 0.42} L${r * 0.4} ${r * 0.3} H${-r * 0.4} Z`} {...s} strokeLinejoin="round" />;
    case 'trader':
      return (
        <path
          d={`M0 ${-r * 0.44} L${r * 0.44} 0 L0 ${r * 0.44} L${-r * 0.44} 0 Z`}
          fill="var(--tag)"
          stroke="var(--ink)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      );
  }
}

export default function TankPlan() {
  const [sel, setSel] = useState<string>('trader-1');
  const node = NODES.find((n) => n.id === sel)!;
  const info = ROLE_INFO[node.role];
  const byId = (id: string) => NODES.find((n) => n.id === id)!;

  function onKey(e: KeyboardEvent, id: string) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSel(id);
    }
  }

  return (
    <div className="plan">
      <figure className="plan__figure">
        <svg viewBox="0 0 960 500" role="group" aria-label="Plan view of a Hatchery agent tree. Select an agent to see what it can and cannot do.">
          {/* The elder's watch area */}
          <rect x="24" y="186" width="912" height="296" rx="18" fill="none" stroke="var(--tag-deep)" strokeWidth="2" strokeDasharray="7 7" />
          <text x="262" y="212" className="plan__zone">
            Watched by elder
          </text>

          {/* Pipework: money and commands flow down */}
          <path d={pipePath(byId('root'), byId('lead-0'))} className="plan__pipe" />
          <path d={pipePath(byId('root'), byId('lead-1'))} className="plan__pipe" />
          <path d={pipePath(byId('root'), byId('lead-2'))} className="plan__pipe" />
          {[0, 1, 2].flatMap((i) => [
            <path key={`u${i}`} d={pipePath(byId(`lead-${i}`), byId(`util-${i}`))} className="plan__pipe" />,
            <path key={`t${i}`} d={pipePath(byId(`lead-${i}`), byId(`trader-${i}`))} className="plan__pipe" />,
          ])}
          {/* Reports flow up: elder → root */}
          <path d="M126 66 H440" className="plan__report" />
          <path d="M432 60 L442 66 L432 72" className="plan__report plan__report--head" />
          <text x="150" y="52" className="plan__zone plan__zone--tag">
            reports only to root
          </text>

          {NODES.map((n) => {
            const selected = n.id === sel;
            return (
              <g
                key={n.id}
                transform={`translate(${n.x} ${n.y})`}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`${ROLE_INFO[n.role].title}, ${n.label}`}
                className="plan__node"
                data-selected={selected}
                onClick={() => setSel(n.id)}
                onMouseEnter={() => setSel(n.id)}
                onFocus={() => setSel(n.id)}
                onKeyDown={(e) => onKey(e, n.id)}
              >
                <circle r={n.r + 9} className="plan__halo" />
                <circle r={n.r} className="plan__tank" strokeDasharray={n.role === 'elder' ? '6 5' : undefined} />
                <circle r={n.r - 7} className="plan__water" />
                <Mark role={n.role} r={n.r} />
                <text y={n.r + 22} className="plan__label">
                  {n.label}
                </text>
              </g>
            );
          })}
        </svg>
        <figcaption className="plan__cap">
          <span className="note">
            <span className="note__dot" /> Synthetic example tree. Hover or focus any tank.
          </span>
        </figcaption>
      </figure>

      <aside className="plan__detail" aria-live="polite">
        <span className="tag">{info.title}</span>
        <h3 className="plan__title">{info.title}</h3>
        <p className="plan__pattern mono">{info.pattern}</p>
        <p className="plan__holds">
          <strong>Holds:</strong> {info.holds}
        </p>
        <div className="plan__lists">
          <div>
            <h4 className="plan__sub">Can</h4>
            <ul>
              {info.can.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
          <div>
            <h4 className="plan__sub">Cannot</h4>
            <ul className="plan__cannot">
              {info.cannot.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="plan__enforced">
          <h4 className="plan__sub">Enforced by</h4>
          <dl>
            {info.enforced.map((e) => (
              <div key={e.chain + e.how} className="plan__row">
                <dt>{e.chain}</dt>
                <dd>{e.how}</dd>
              </div>
            ))}
          </dl>
        </div>
      </aside>
    </div>
  );
}
