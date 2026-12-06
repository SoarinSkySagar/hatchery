import { useEffect, useState } from 'react';
import { useData } from '../data/live';
import { ago, localClock } from '../data/time';

/** Ticks once a second so "N s ago" counts up between snapshots. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** The last epoch that ran: its realloc line (number and time) when the feed has one, else the newest journal epoch. */
export function useLastEpoch(): { epoch: number; at: number | null } | null {
  const { activity, epochs } = useData();
  const line = activity.find((l) => l.kind === 'realloc');
  const n = line ? Number(/epoch (\d+)/.exec(line.text)?.[1]) : NaN;
  if (line && Number.isFinite(n)) return { epoch: n, at: line.at ?? null };
  if (epochs.length) return { epoch: Math.max(...epochs.map((e) => e.epoch)), at: null };
  return null;
}

/**
 * The dashboard header's live line for the tree being viewed: how many agents run now, when one last did something,
 * and the last epoch. Refreshes with every snapshot (10 s) and counts seconds in between.
 */
export default function LiveStatus() {
  const { source, agents, activity, readAt } = useData();
  const now = useNow();
  const last = useLastEpoch();
  if (source !== 'live') return null;
  const active = agents.filter((a) => a.status === 'active').length;
  const newest = activity.reduce<number | null>((m, l) => (l.at != null && (m === null || l.at > m) ? l.at : m), null);
  const fresh = now - readAt < 30_000;
  return (
    <p className="live-status">
      <span className="live-status__item">
        <span className={`live-status__dot ${fresh ? 'live-status__dot--on' : ''}`} aria-hidden="true" />
        <strong className="mono">{active}</strong> {active === 1 ? 'agent' : 'agents'} active
      </span>
      <span className="live-status__item">
        Last agent activity:{' '}
        <strong className="mono">{newest === null ? 'none yet' : ago(newest, now)}</strong>
      </span>
      <span className="live-status__item">
        Last epoch:{' '}
        <strong className="mono">{last ? `#${last.epoch}${last.at != null ? ` at ${localClock(last.at).slice(0, 5)}` : ''}` : 'none yet'}</strong>
      </span>
      <span className="live-status__item live-status__quiet">updated {ago(readAt, now)}</span>
    </p>
  );
}
