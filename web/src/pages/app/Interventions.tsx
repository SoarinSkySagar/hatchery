import { Link } from 'react-router-dom';
import { PageHead, agentPath } from '../../components/bits';
import { useData } from '../../data/live';
import { localClock } from '../../data/time';
import type { LogLine } from '../../data/types';

/** What each of the elder's checks means, in plain words. */
const CHECK: Record<string, { label: string; meaning: string }> = {
  'action-without-brief': { label: 'Action with no brief', meaning: 'A trader acted without a brief from its desk first. Worth a look: traders should only act on the desk’s call.' },
  'draw-over-80': { label: 'Allowance over 80 % used', meaning: 'A trader has drawn most of the money it was given. Normal right after an epoch hands it money; the next epoch tops it up or takes it back.' },
  silent: { label: 'Agent went silent', meaning: 'An agent has not reported for a while. Usually a slow network or an unfunded desk; it recovers on its own.' },
  'onchain-reject': { label: 'Rejected on-chain', meaning: 'A chain refused one of the agent’s transactions, for example a spending cap or too little gas. Nothing was moved.' },
};

/** Interventions recorded on the tree, worded for people. */
function describe(l: LogLine): { who: 'You' | 'Platform'; what: string } | null {
  let d: Record<string, unknown> = {};
  try { d = JSON.parse(l.text) as Record<string, unknown>; } catch { /* plain text */ }
  const desk = typeof d.desk === 'string' ? (d.desk === 'eth-desk' ? 'ETH desk' : d.desk === 'hbar-desk' ? 'HBAR desk' : d.desk) : '';
  switch (d.action) {
    case 'desk-start': return { who: 'You', what: `Started the ${desk}: its agents began working.` };
    case 'desk-pause': return { who: 'You', what: `Paused the ${desk}: its agents stopped researching and trading.` };
    case 'desk-resume': return { who: 'You', what: `Resumed the ${desk}.` };
    case 'withdraw': return { who: 'You', what: `Withdrew ${d.amount ?? ''} ${String(d.asset ?? '').toUpperCase()} to your wallet.` };
    case 'stop-loss': return { who: 'Platform', what: `Stop-loss: ${String(d.trader ?? l.agent)} lost too much, so its positions were closed and it was stopped (it is reborn as a new variant at the next epoch).` };
    case 'take-profit': return { who: 'Platform', what: `Take-profit: ${String(d.trader ?? l.agent)} locked in its gain.` };
  }
  if (l.kind === 'cut') return { who: 'Platform', what: `Cut ${l.agent} for poor results; it is reborn in place as an experiment.` };
  if (l.kind === 'reborn') return { who: 'Platform', what: `${l.agent} was reborn with new settings.` };
  if (l.kind === 'intervention') return { who: 'Platform', what: l.text };
  return null;
}

export default function Interventions() {
  const { findings: FINDINGS, activity, rootName } = useData();
  const events = activity
    .filter((l) => l.kind === 'intervention' || l.kind === 'cut' || l.kind === 'reborn')
    .map((l) => ({ l, d: describe(l) }))
    .filter((x): x is { l: LogLine; d: NonNullable<ReturnType<typeof describe>> } => x.d !== null)
    .sort((a, b) => (b.l.at ?? 0) - (a.l.at ?? 0)); // newest first, whatever order the API sent
  const findings = [...FINDINGS].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const when = (x: { at?: number | null; t: string }) => (x.at != null ? localClock(x.at) : x.t);
  return (
    <>
      <PageHead
        title="Interventions"
        sub="Every change to your tree, by you or by the platform, and what the elder agent noticed while checking your agents. Newest first, in your local time."
      />

      <section className="panel" aria-labelledby="iv-events">
        <div className="panel__head">
          <h2 className="panel__title" id="iv-events">Changes to your tree</h2>
        </div>
        <div className="panel__body">
          <p className="muted">Desk starts, pauses and withdrawals you made; stop-losses, take-profits and agents cut and reborn by the platform.</p>
          {events.length === 0 ? (
            <p className="muted">Nothing yet. Starting a desk shows up here.</p>
          ) : (
            <ul className="finds">
              {events.map(({ l, d }, i) => (
                <li key={`${l.agent}-${l.t}-${i}`} className="find panel">
                  <div className="find__main">
                    <div className="find__top">
                      <span className={`chip ${d.who === 'You' ? 'chip--plain' : 'chip--low'}`}>{d.who}</span>
                      <span className="mono find__t">{when(l)}</span>
                    </div>
                    <p className="find__detail">{d.what}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="panel" aria-labelledby="iv-findings">
        <div className="panel__head">
          <h2 className="panel__title" id="iv-findings">What the elder noticed</h2>
        </div>
        <div className="panel__body">
          <p className="muted">
            The elder is an agent in your tree that watches the others and reports anything unusual. Findings are information: low ones are
            usually normal, high ones deserve a look.
          </p>
          {findings.length === 0 ? (
            <p className="muted">No findings. The elder checks your agents every minute.</p>
          ) : (
            <ul className="finds">
              {findings.map((f) => (
                <li key={f.id} className="find panel">
                  <div className="find__main">
                    <div className="find__top">
                      <span className={`chip chip--${f.severity}`}>{f.severity === 'high' ? 'High' : 'Low'}</span>
                      <span className="find__check">{CHECK[f.check]?.label ?? f.check}</span>
                      <span className="mono find__t">{when(f)}</span>
                    </div>
                    <p className="find__detail">{f.detail}</p>
                    {CHECK[f.check] && <p className="muted">{CHECK[f.check]!.meaning}</p>}
                    <p className="find__agent">
                      Agent <Link to={agentPath(f.agent, rootName)} className="mono">{f.agent}</Link>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
