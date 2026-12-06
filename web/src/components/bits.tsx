import { Link } from 'react-router-dom';
import type { LogLine, Status } from '../data/types';
import { useData } from '../data/live';
import { localClock } from '../data/time';
import { detailText, kindLabel } from '../data/activity';

export function StatusChip({ status }: { status: Status }) {
  return <span className={`chip chip--${status}`}>{status[0].toUpperCase() + status.slice(1)}</span>;
}

export function Allowance({ drawn, limit, unit }: { drawn: number; limit: number; unit: string }) {
  const pct = limit === 0 ? 0 : Math.min(100, (drawn / limit) * 100);
  const tone = pct >= 80 ? 'bar__fill--tag' : '';
  return (
    <div className="allow">
      <div className="bar" role="img" aria-label={`${drawn} of ${limit} ${unit} drawn`}>
        <span className={`bar__fill ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="allow__text mono">
        {drawn} / {limit} {unit}
      </span>
    </div>
  );
}

export function PageHead({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="phead">
      <div className="phead__text">
        <h1 className="phead__title">{title}</h1>
        {sub && <p className="phead__sub">{sub}</p>}
      </div>
      {children && <div className="phead__actions">{children}</div>}
    </header>
  );
}

const TONE_CHIP: Record<string, string> = { ok: 'chip--active', bad: 'chip--high', warn: 'chip--low' };

export function LogTable({ lines, compact = false }: { lines: LogLine[]; compact?: boolean }) {
  const { rootName, findAgent } = useData();
  const roleOf = (a: string) => findAgent(a)?.agent.role;
  return (
    <div className="table-wrap">
      <table className={`table table--hover logtable ${compact ? 'logtable--compact' : ''}`}>
        <thead>
          <tr>
            <th>Time</th>
            <th>Network</th>
            <th>Agent</th>
            <th>Event</th>
            {!compact && <th>Detail</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.t + l.agent + i}>
              <td className="mono">
                {l.at != null ? <time dateTime={new Date(l.at).toISOString()} title={new Date(l.at).toLocaleString()}>{localClock(l.at)}</time> : l.t}
              </td>
              <td>{l.chain}</td>
              <td className="mono logtable__agent">
                <Link to={agentPath(l.agent, rootName)}>{l.agent}</Link>
              </td>
              <td>
                <span className={`chip ${TONE_CHIP[l.tone ?? ''] ?? 'chip--plain'}`}>{kindLabel(l, roleOf)}</span>
              </td>
              {!compact && <td>{detailText(l)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Profile link for an agent; a short name (as logs write it) is taken to be under the tree's root `rootName`. */
export function agentPath(shortName: string, rootName: string) {
  const full = shortName.includes('.eth') ? shortName : `${shortName}.${rootName}`;
  return `/app/agents/${encodeURIComponent(full)}`;
}

/** Shown where engine buttons used to be: v3 exposes no engine actions, each user's tree runs on its own. */
export function ScheduleNote() {
  return (
    <p className="note schedule-note">
      <span className="note__dot" /> Each tree runs on the platform’s schedule: epochs, scores, pauses and prunes happen on their own, so there are no engine buttons here.
    </p>
  );
}
