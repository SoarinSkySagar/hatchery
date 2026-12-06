/**
 * When a log or finding entry happened, as a unix time in milliseconds.
 *
 * The API runs on a UTC server and sends `t` as a bare "HH:MM:SS" UTC clock time (no date, no zone). Shown as-is, a
 * viewer in UTC+5:30 sees every event 5.5 h in the past. So: a numeric `ts` (unix seconds) wins when the entry has one;
 * otherwise `t` is read as that UTC clock time on today's UTC date, and if that instant is more than a minute in the
 * future it is from before UTC midnight, so one day is taken off. Null when `t` is not a clock time.
 */
export function entryTime(e: { t: string; ts?: number }, now = Date.now()): number | null {
  if (typeof e.ts === 'number' && Number.isFinite(e.ts) && e.ts > 0) return e.ts * 1000;
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(e.t.trim());
  if (!m) return null;
  const d = new Date(now);
  let at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[1]), Number(m[2]), Number(m[3]));
  if (at > now + 60_000) at -= 86_400_000;
  return at;
}

/** A unix time (ms) as the viewer's local clock time, e.g. "14:05:09". */
export const localClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** "12 s ago", "4 min ago", "2 h ago". */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}
