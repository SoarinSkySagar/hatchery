import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { LogTable, PageHead } from '../../components/bits';
import { useData } from '../../data/live';
import { isMeaningful } from '../../data/activity';

/** What a fresh tree's feed will show, and when. */
export function ActivityEmpty({ desks }: { desks: number }) {
  const { mode } = useData();
  if (mode !== 'own') return <div className="panel__body empty-state"><p className="empty-state__title">Nothing has happened in this tree yet.</p></div>;
  return (
    <div className="panel__body empty-state">
      <p className="empty-state__title">Nothing has happened yet.</p>
      {desks === 0 ? (
        <p>
          Your tree has no desk running, so no agent is working. <Link to="/app">Start a desk on the Overview</Link>: within a few minutes its researchers
          post their first forecasts here, then the intel’s plan and the desk’s briefs to its traders.
        </p>
      ) : (
        <p>
          Your desk’s agents are running. Within a few minutes the intel’s plan and the desk’s briefs show up here; trades appear when a trader is
          confident and its desk has money, and every 30 minutes an epoch scores everyone and moves money by reputation.
        </p>
      )}
    </div>
  );
}

export default function Activity() {
  const { activity, findAgent, desks } = useData();
  const [all, setAll] = useState(false);
  const meaningful = useMemo(() => activity.filter((l) => isMeaningful(l, (a) => findAgent(a)?.agent.role)), [activity, findAgent]);
  const hidden = activity.length - meaningful.length;
  const lines = all ? activity : meaningful;

  return (
    <>
      <PageHead
        title="Activity"
        sub="What your agents did, newest first, in your local time. Each line is a message on the agent’s Hedera topic; the network is where its desk trades. Updates every 10 seconds."
      />
      <div className="filters" role="group" aria-label="Which events to show">
        <button type="button" className="seg__btn filters__btn" aria-pressed={!all} onClick={() => setAll(false)}>
          Meaningful events
        </button>
        <button type="button" className="seg__btn filters__btn" aria-pressed={all} onClick={() => setAll(true)} disabled={hidden === 0 && !all}>
          Show all ({hidden} hidden)
        </button>
      </div>
      {!all && hidden > 0 && (
        <p className="field__hint">
          Hidden: routine lines such as “decision: none” (a trader not confident enough to trade, the usual case) and researchers’ forecasts.
        </p>
      )}
      <section className="panel" aria-label="Activity log">
        {activity.length === 0 ? (
          <ActivityEmpty desks={desks.length} />
        ) : lines.length === 0 ? (
          <div className="panel__body empty-state">
            <p className="empty-state__title">No trades, briefs or epochs yet.</p>
            <p>
              Your agents are working ({hidden} routine {hidden === 1 ? 'line' : 'lines'} so far). Briefs and the intel’s plan show up within minutes; trades
              when a trader is confident and funded; the first epoch within 30 minutes.
            </p>
          </div>
        ) : (
          <LogTable lines={lines} />
        )}
      </section>
    </>
  );
}
