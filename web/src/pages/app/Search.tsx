import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AgentTree from '../../components/AgentTree';
import { PageHead, StatusChip } from '../../components/bits';
import { API_URL, ApiError, apiErrorText, readHeaders } from '../../data/api';
import type { AgentRow, Role, Status } from '../../data/types';
import { ROLE_INFO } from '../../data/rules';
import { useSession } from '../../data/session';
import { PLATFORM_NAME, rootNameOf } from '../../data/username';

/** `GET /api/ens/search` row. */
interface Hit {
  name: string;
  username: string;
  role: string;
  label: string;
  status: string;
  depth: number;
}
/** A node of `GET /api/ens/name/:name`. */
interface NodeView {
  name: string;
  label: string;
  role: string;
  status: string;
  rep: number;
  depth: number;
  parent: string | null;
  instrument?: string;
  venue?: string;
  topic?: string;
  generation?: number;
}
interface NameView {
  name: string;
  username: string;
  rootName: string;
  node: NodeView;
  subtree: NodeView[];
  truncated: boolean;
  ens: { records: Record<string, string>; addr60?: string } | null;
  ensError?: string;
  ensAppUrl: string;
}

const DEBOUNCE_MS = 300;
const RECORD_KEYS = ['hatchery.kind', 'role', 'parent', 'hatchery.rep', 'hatchery.desk', 'status', 'limit', 'description'];

/** Why a query is not sent, or null when it is (same rule as the API: 2-100 of a-z 0-9 . -). */
function queryProblem(q: string): string | null {
  if (q.length < 2) return '';
  if (q.length > 100) return 'At most 100 characters.';
  if (/[^a-z0-9.-]/.test(q)) return 'ENS names use letters, digits, dots and hyphens only.';
  return null;
}

async function read<T>(path: string, token: string | null, signal: AbortSignal): Promise<T> {
  const r = await fetch(`${API_URL}${path}`, { headers: readHeaders(token), signal });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new ApiError(r.status, typeof j.error === 'string' && j.error ? j.error : `the API answered ${r.status}`);
  return j;
}

const isRole = (r: string): r is Role => r in ROLE_INFO;
const isStatus = (s: string): s is Status => s === 'active' || s === 'paused' || s === 'pruned' || s === 'stopped';
const statusOf = (s: string): Status => (isStatus(s) ? s : 'stopped');
const roleTitle = (r: string) => (isRole(r) ? ROLE_INFO[r].title : r);

/** A search result row's chips: role and status. */
function RowChips({ role, status }: { role: string; status: string }) {
  return (
    <span className="chips ens-row__chips">
      <span className="chip chip--plain">{roleTitle(role)}</span>
      <StatusChip status={statusOf(status)} />
    </span>
  );
}

export default function Search() {
  const { session } = useSession();
  const token = session?.token ?? null;
  const [params, setParams] = useSearchParams();
  const selected = params.get('name')?.trim().toLowerCase() || null;
  const [text, setText] = useState(() => params.get('q') ?? '');
  const q = text.trim().toLowerCase();
  const problem = queryProblem(q);

  const [hits, setHits] = useState<{ q: string; results: Hit[]; truncated: boolean } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [detail, setDetail] = useState<NameView | null>(null);
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [detailError, setDetailError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);

  // Debounced search; the query is kept in the URL (replace) so a shared link or the back button restores it
  useEffect(() => {
    if (problem !== null) {
      setHits(null);
      setSearching(false);
      setSearchError(null);
      if (q === '') setParams((p) => { const n = new URLSearchParams(p); n.delete('q'); return n; }, { replace: true });
      return;
    }
    const ctl = new AbortController();
    setSearching(true);
    const t = setTimeout(() => {
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.set('q', q);
        return n;
      }, { replace: true });
      read<{ results: Hit[]; truncated: boolean }>(`/api/ens/search?${new URLSearchParams({ q })}`, token, ctl.signal)
        .then((r) => {
          setHits({ q, results: r.results ?? [], truncated: !!r.truncated });
          setSearchError(null);
        })
        .catch((e) => {
          if (ctl.signal.aborted) return;
          setHits(null);
          setSearchError(apiErrorText(e));
        })
        .finally(() => {
          if (!ctl.signal.aborted) setSearching(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // setParams changes identity with the URL; the query alone decides when to search
  }, [q, problem, token]);

  // The selected name (from a result or `?name=`): its node, subtree and ENS records
  useEffect(() => {
    if (!selected) {
      setDetail(null);
      setDetailState('idle');
      return;
    }
    const ctl = new AbortController();
    setDetailState('loading');
    setDetailError(null);
    read<NameView>(`/api/ens/name/${encodeURIComponent(selected)}`, token, ctl.signal)
      .then((d) => {
        setDetail(d);
        setDetailState('idle');
      })
      .catch((e) => {
        if (ctl.signal.aborted) return;
        setDetail(null);
        setDetailState('error');
        setDetailError(
          e instanceof ApiError && e.status === 404 ? `No public agent named ${selected} on Hatchery.`
          : e instanceof ApiError && e.status === 400 ? `${selected} is not a Hatchery name: Hatchery names end with .${PLATFORM_NAME}.`
          : apiErrorText(e),
        );
      });
    return () => ctl.abort();
  }, [selected, token]);

  useEffect(() => {
    if (detail && focusDetail.current) {
      focusDetail.current = false;
      headingRef.current?.focus();
    }
  }, [detail]);

  const groups = useMemo(() => {
    const m = new Map<string, Hit[]>();
    for (const h of hits?.results ?? []) m.set(h.username, [...(m.get(h.username) ?? []), h]);
    return [...m.entries()];
  }, [hits]);

  const linkFor = (name: string) => {
    const p = new URLSearchParams(params);
    p.set('name', name);
    if (problem === null) p.set('q', q);
    return `/app/search?${p}`;
  };

  // Arrow keys: from the box into the results, and between results
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLAnchorElement>('[data-result]') ?? []);
  function onInputKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      const first = rows()[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'Escape' && text) {
      e.preventDefault();
      setText('');
    }
  }
  function onRowKey(e: KeyboardEvent<HTMLAnchorElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = rows();
    const i = all.indexOf(e.currentTarget);
    const next = e.key === 'ArrowDown' ? all[i + 1] : all[i - 1];
    if (next) next.focus();
    else if (e.key === 'ArrowUp') inputRef.current?.focus();
  }

  const status =
    problem ? problem
    : problem === '' ? ''
    : searchError ? `Search failed: ${searchError}.`
    : searching && !hits ? 'Searching…'
    : hits ? (hits.results.length === 0 ? `No public names match “${hits.q}”.` : `${hits.results.length}${hits.truncated ? '+' : ''} ${hits.results.length === 1 ? 'name' : 'names'} in ${groups.length} ${groups.length === 1 ? 'tree' : 'trees'}${hits.truncated ? ' (best 50 shown)' : ''}.`)
    : '';

  const agents: AgentRow[] = useMemo(
    () =>
      (detail?.subtree ?? []).map((n) => ({
        name: n.name,
        label: n.label,
        role: isRole(n.role) ? n.role : 'utility',
        team: null,
        status: statusOf(n.status),
        holds: `Rep ${n.rep.toFixed(2)}`,
        records: { parent: n.parent ?? '', ...(n.generation !== undefined ? { generation: String(n.generation) } : {}) },
      })),
    [detail],
  );

  return (
    <>
      <PageHead title="ENS search" sub={`Every Hatchery agent has a real ENS name on Sepolia under ${PLATFORM_NAME}. Search the public trees of everyone on the platform and open any subtree.`} />

      <div className="grid-2 ens-search">
        <section className="panel" aria-labelledby="ens-find">
          <div className="panel__head">
            <h2 className="panel__title" id="ens-find">Find a name</h2>
          </div>
          <div className="panel__body detail-stack">
            <div className="field">
              <label className="field__label" htmlFor="ens-q">ENS name or part of one</label>
              <input
                id="ens-q"
                ref={inputRef}
                type="search"
                className="input input--mono"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onInputKey}
                placeholder={`spot.hbar-desk.alice.${PLATFORM_NAME}`}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby="ens-q-status"
                aria-invalid={!!problem}
              />
              <p className={`field__hint${problem || searchError ? ' field__hint--bad' : ''}`} id="ens-q-status" role="status" aria-live="polite">
                {status || 'Try a username, a desk such as hbar-desk, or a role such as spot. Arrow keys move through the results.'}
              </p>
            </div>

            {groups.length > 0 && (
              <div className="ens-results" ref={listRef} aria-busy={searching}>
                {groups.map(([username, list]) => (
                  <section key={username} className="ens-group" aria-labelledby={`ens-g-${username}`}>
                    <h3 className="ens-group__title mono" id={`ens-g-${username}`}>{rootNameOf(username)}</h3>
                    <ul className="ens-group__list">
                      {list.map((h) => (
                        <li key={h.name}>
                          <Link
                            to={linkFor(h.name)}
                            className="ens-row"
                            data-result
                            aria-current={h.name === selected ? 'true' : undefined}
                            onKeyDown={onRowKey}
                            onClick={() => { focusDetail.current = true; }}
                          >
                            <span className="ens-row__name mono">{h.name}</span>
                            <RowChips role={h.role} status={h.status} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="ens-detail" aria-busy={detailState === 'loading'}>
          <div className="panel__head">
            <h2 className="panel__title ens-detail__title mono" id="ens-detail" ref={headingRef} tabIndex={-1}>
              {detail?.name ?? selected ?? 'No name selected'}
            </h2>
          </div>
          <div className="panel__body detail-stack">
            {!selected && <p className="muted">Pick a result to see the agent, its subtree and its records on ENS.</p>}
            {selected && detailState === 'loading' && !detail && <p className="muted" role="status">Loading {selected}…</p>}
            {detailState === 'error' && <p role="alert">{detailError}</p>}
            {detail && <Details d={detail} />}
          </div>
        </section>
      </div>

      {detail && (
        <section className="ens-subtree" aria-labelledby="ens-sub">
          <h2 className="panel__title ens-subtree__title" id="ens-sub">
            Subtree <span className="muted">({detail.subtree.length}{detail.truncated ? ', first 300' : ''} {detail.subtree.length === 1 ? 'agent' : 'agents'})</span>
          </h2>
          <AgentTree
            key={detail.name}
            agents={agents}
            teams={[]}
            rootName={detail.name}
            live
            subtree
            caption={`${detail.username}’s tree from ${detail.name} down. Select any tank.`}
          />
        </section>
      )}
    </>
  );
}

function Details({ d }: { d: NameView }) {
  const n = d.node;
  const rows: [string, string][] = [
    ['Tree', d.rootName],
    ['Parent', n.parent ?? 'None (root)'],
    ['Depth', String(n.depth)],
    ['Reputation', n.rep.toFixed(2)],
    ...(n.generation !== undefined ? [['Generation', String(n.generation)] as [string, string]] : []),
    ...(n.instrument ? [['Instrument', n.instrument] as [string, string]] : []),
    ...(n.venue ? [['Venue', n.venue] as [string, string]] : []),
    ...(n.topic ? [['Topic', n.topic] as [string, string]] : []),
  ];
  const records = d.ens ? RECORD_KEYS.filter((k) => d.ens!.records[k]).map((k) => [k, d.ens!.records[k]!] as const) : [];
  return (
    <>
      <div className="chips">
        <span className="tag">{roleTitle(n.role)}</span>
        <StatusChip status={statusOf(n.status)} />
      </div>
      <dl className="ens-kv">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="mono">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="ens-records">
        <h3 className="fund__sub">On-chain ENS records (Sepolia)</h3>
        {!d.ens ? (
          <p className="muted">Could not read ENS right now; try again in a minute.</p>
        ) : records.length === 0 && !d.ens.addr60 ? (
          <p className="muted">No records are set on chain for this name.</p>
        ) : (
          <dl className="ens-kv">
            {records.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className="mono">{v}</dd>
              </div>
            ))}
            {d.ens.addr60 && (
              <div>
                <dt>addr (ETH)</dt>
                <dd className="mono">{d.ens.addr60}</dd>
              </div>
            )}
          </dl>
        )}
      </div>

      <div className="verify">
        <a href={d.ensAppUrl} target="_blank" rel="noreferrer noopener" className="btn btn--sm">
          View on ENS
        </a>
        <Link to={`/app?u=${encodeURIComponent(d.username)}`} className="btn btn--ghost btn--sm">
          Open this tree
        </Link>
      </div>
    </>
  );
}
