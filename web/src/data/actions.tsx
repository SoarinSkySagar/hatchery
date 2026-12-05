import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { API_URL, useData } from './live';

interface Job {
  id: string;
  label: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  error?: string;
}

interface Actions {
  /** The action that is running or just finished (shown in the top bar). */
  job: Job | null;
  busy: boolean;
  /** False when the engine API is not reachable: the buttons then do nothing, as before. */
  enabled: boolean;
  run: (path: string, body?: object) => Promise<void>;
  dismiss: (findingId: string) => Promise<void>;
}

const Ctx = createContext<Actions>({ job: null, busy: false, enabled: false, run: async () => undefined, dismiss: async () => undefined });

const headers = { 'content-type': 'application/json', 'x-hatchery-action': '1' };

/** Starts engine actions and follows them. They take minutes on testnet, so each one is a job we poll. */
export function ActionsProvider({ children }: { children: ReactNode }) {
  const { source, refresh } = useData();
  const [job, setJob] = useState<Job | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const enabled = source === 'live';
  const busy = job?.state === 'queued' || job?.state === 'running';

  useEffect(() => () => clearTimeout(timer.current), []);

  const follow = useCallback(
    async (id: string) => {
      try {
        const r = await fetch(`${API_URL}/api/jobs/${id}`);
        const j = (await r.json()) as Job;
        setJob(j);
        if (j.state === 'done' || j.state === 'failed') {
          await refresh();
          timer.current = setTimeout(() => setJob((cur) => (cur?.id === id ? null : cur)), 12000);
          return;
        }
      } catch {
        /* keep polling: the engine may be busy signing */
      }
      timer.current = setTimeout(() => void follow(id), 3000);
    },
    [refresh],
  );

  const post = useCallback(
    async (path: string, body?: object) => {
      const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
      const j = (await r.json().catch(() => ({}))) as Job & { error?: string };
      return { ok: r.ok, j };
    },
    [],
  );

  const run = useCallback(
    async (path: string, body?: object) => {
      if (!enabled || busy) return;
      try {
        const { ok, j } = await post(path, body);
        if (!ok) return setJob({ id: 'err', label: 'Action refused', state: 'failed', error: j.error ?? 'refused' });
        setJob(j);
        void follow(j.id);
      } catch {
        setJob({ id: 'err', label: 'Action failed', state: 'failed', error: 'the engine API did not answer' });
      }
    },
    [enabled, busy, post, follow],
  );

  const dismiss = useCallback(
    async (findingId: string) => {
      if (!enabled) return;
      await post(`/api/actions/findings/${findingId}/dismiss`);
      await refresh();
    },
    [enabled, post, refresh],
  );

  return <Ctx.Provider value={{ job, busy, enabled, run, dismiss }}>{children}</Ctx.Provider>;
}

export const useActions = () => useContext(Ctx);

/** Top-bar note for the running action. Renders nothing when idle. */
export function JobNote() {
  const { job } = useActions();
  if (!job) return null;
  const text =
    job.state === 'failed' ? `${job.label} failed: ${job.error ?? 'unknown error'}`
    : job.state === 'done' ? `${job.label}: done`
    : `${job.label}: ${job.state === 'queued' ? 'queued' : 'running on the testnets, this can take a few minutes'}…`;
  return (
    <span className="note shell__job" role="status" data-state={job.state}>
      <span className="note__dot" /> {text}
    </span>
  );
}
