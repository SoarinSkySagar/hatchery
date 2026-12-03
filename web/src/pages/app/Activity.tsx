import { LogTable, PageHead } from '../../components/bits';
import { useData } from '../../data/live';

const FILTERS = ['All', 'Hedera', 'Sepolia', 'ENS', 'Refused', 'Interventions'];

export default function Activity() {
  const { activity: ACTIVITY } = useData();
  return (
    <>
      <PageHead
        title="Activity"
        sub="Every decision and action, in order. In a live run each line is a Hedera topic message anyone can read."
      />
      <div className="filters" role="group" aria-label="Filters">
        {FILTERS.map((f, i) => (
          <button key={f} type="button" className="seg__btn filters__btn" aria-pressed={i === 0}>
            {f}
          </button>
        ))}
      </div>
      <section className="panel" aria-label="Activity log">
        <LogTable lines={ACTIVITY} />
      </section>
    </>
  );
}
