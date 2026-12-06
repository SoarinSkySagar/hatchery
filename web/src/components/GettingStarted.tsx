import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { gasOf, goToFunding, type Desk } from '../data/desks';
import { useLastEpoch } from './LiveStatus';
import { localClock } from '../data/time';

type StepState = 'done' | 'now' | 'waiting' | 'todo';

const STATE_TEXT: Record<StepState, string> = { done: 'Done', now: 'In progress', waiting: 'Waiting', todo: 'To do' };

function Step({ n, title, state, children }: { n: number; title: string; state: StepState; children: ReactNode }) {
  return (
    <li className="gs__step" data-state={state}>
      <span className="gs__num" aria-hidden="true">
        {state === 'done' ? '✓' : n}
      </span>
      <div className="gs__text">
        <h3 className="gs__title">
          {title} <span className="sr-only">: </span>
          <span className={`chip ${state === 'done' ? 'chip--active' : state === 'todo' ? 'chip--plain' : 'chip--paused'}`}>{STATE_TEXT[state]}</span>
        </h3>
        {children}
      </div>
    </li>
  );
}

const STORE = 'hatchery.gs.open';

/**
 * The owner's "Getting started" checklist at the top of the Overview. Every step's state comes from the desks list
 * and the live tree: (1) a desk started, (2) its network's root holds tUSD, (3) an epoch handed tUSD to the traders
 * (`tusdAllocated > 0`), (4) watch it run. Collapses to one line once everything is done.
 */
export default function GettingStarted({ desks }: { desks: Desk[] | null }) {
  const last = useLastEpoch();
  const started = (desks ?? []).filter((d) => d.status === 'active' || d.status === 'paused');
  const starting = (desks ?? []).some((d) => d.status === 'starting');
  const tusd = (d: Desk) => (d.funding.balances ? d.funding.balances.tusdFree + d.funding.balances.tusdAllocated : 0);
  const funded = started.filter((d) => tusd(d) > 0);
  const allocated = started.some((d) => (d.funding.balances?.tusdAllocated ?? 0) > 0);

  const s1: StepState = started.length ? 'done' : 'now';
  const s2: StepState = funded.length ? 'done' : started.length ? 'now' : 'todo';
  const s3: StepState = allocated ? 'done' : funded.length ? 'waiting' : 'todo';
  const s4: StepState = allocated ? 'done' : started.length ? 'now' : 'todo';
  const allDone = s1 === 'done' && s2 === 'done' && s3 === 'done';

  const [open, setOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORE) !== 'closed';
    } catch {
      return true;
    }
  });
  // open until everything is done; after that the owner's choice (remembered in this browser)
  const shown = !allDone || open;
  useEffect(() => {
    if (!allDone) return;
    try {
      if (localStorage.getItem(STORE) === null) setOpen(false);
    } catch {
      /* storage blocked */
    }
  }, [allDone]);
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem(STORE, v ? 'closed' : 'open');
      } catch {
        /* storage blocked */
      }
      return !v;
    });
  };

  if (!desks) return null;
  const toFund = started.find((d) => tusd(d) === 0) ?? started[0];

  return (
    <section className="panel gs" aria-labelledby="gs-title">
      <div className="panel__head">
        <h2 className="panel__title" id="gs-title">
          {allDone ? 'Your tree is set up' : 'Getting started'}
        </h2>
        {allDone ? (
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={shown} aria-controls="gs-steps" onClick={toggle}>
            {shown ? 'Hide steps' : 'Show steps'}
          </button>
        ) : (
          <span className="chip chip--plain">
            {[s1, s2, s3].filter((s) => s === 'done').length} of 3 done
          </span>
        )}
      </div>
      {allDone && !shown && (
        <div className="panel__body">
          <p className="muted">All set: your desk is running and your traders hold tUSD. <Link to="/app/tree">Agent tree</Link> · <Link to="/app/activity">Activity</Link></p>
        </div>
      )}
      <ol className="gs__steps panel__body" id="gs-steps" hidden={!shown}>
        <Step n={1} title="Start a desk" state={s1}>
          {started.length ? (
            <p>
              {started.map((d) => d.title).join(' and ')} {started.length === 1 ? 'is' : 'are'} running: {started.length === 1 ? 'its' : 'their'} agents research, plan and brief on their own.
            </p>
          ) : starting ? (
            <p>Your desk is being set up (a few minutes). Its agents start working as soon as it is done; this page tells you.</p>
          ) : (
            <p>Pick the HBAR desk (Hedera) or the ETH desk (Sepolia) under Desks and press Start. Its agents are created and start working right away; there is no other step.</p>
          )}
        </Step>
        <Step n={2} title="Fund it" state={s2}>
          {!started.length ? (
            <p>Once a desk runs, send it tUSD (its trading capital) and a little HBAR or ETH (its agents’ fees) on its own network. Until then nothing trades.</p>
          ) : (
            <>
              {started.map((d) => (
                <p key={d.template}>
                  {d.title}: send <strong>tUSD</strong> and <strong>{gasOf(d)}</strong> on <strong>{d.network}</strong> to{' '}
                  {d.funding.address ? <span className="mono gs__addr">{d.funding.address}</span> : 'its address (not ready yet)'}
                  {tusd(d) > 0 ? ' (it holds tUSD now).' : '. No tUSD yet: use “Get 300 test tUSD”, then “Deposit tUSD”.'}
                </p>
              ))}
              {toFund && (
                <button type="button" className="btn btn--sm" onClick={() => goToFunding(toFund.template)}>
                  Go to the {toFund.title}’s funding
                </button>
              )}
            </>
          )}
        </Step>
        <Step n={3} title="First epoch hands the money to your traders" state={s3}>
          <p>
            Every 30 minutes an epoch scores every agent, hands the deposited tUSD to your traders by reputation and seals a proof of it.
            {s3 === 'done'
              ? ' Your traders hold tUSD now.'
              : s3 === 'waiting'
                ? ` Waiting for the next one${last?.at != null ? ` (the last ran at ${localClock(last.at).slice(0, 5)})` : ''}.`
                : ' It does nothing for a desk until the desk has tUSD.'}
          </p>
        </Step>
        <Step n={4} title="Watch your agents live" state={s4}>
          <p>
            See who is running and what each one did, updated every 10 seconds. Most trader decisions are “not confident enough”: they trade only when sure.{' '}
            <Link to="/app/tree">Agent tree</Link> · <Link to="/app/activity">Activity</Link>
          </p>
        </Step>
      </ol>
    </section>
  );
}
