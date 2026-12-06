import { Link } from 'react-router-dom';
import Arrow from '../../components/Arrow';
import EpochBoard from '../../components/EpochBoard';
import DesksPanel from '../../components/DesksPanel';
import VisibilityControl from '../../components/VisibilityControl';
import { Allowance, LogTable, PageHead, ScheduleNote, StatusChip } from '../../components/bits';
import { useData } from '../../data/live';
import { useSession } from '../../data/session';

export default function Overview() {
  const { teams: TEAMS, activity: ACTIVITY, findings: FINDINGS, budget: BUDGET, mode, owner } = useData();
  const { session } = useSession();
  // only the signed-in owner, on their own tree, starts, pauses and funds the desks; others see a public tree's desks
  const funding = mode === 'own' && !!owner && session?.username === owner && session.status === 'ready';
  const viewing = mode === 'public' && !!owner;
  const live = TEAMS.filter((t) => t.status !== 'pruned');
  const hbar = live.filter((t) => t.unit === 'HBAR').reduce((s, t) => s + t.limit, 0);
  const tusd = live.filter((t) => t.unit === 'tUSD').reduce((s, t) => s + t.limit, 0);
  const open = FINDINGS.filter((f) => f.decision === 'open');

  return (
    <>
      {mode === 'demo' ? (
        <PageHead title="Overview" sub={`Epoch ${BUDGET.epoch}. ${live.length} teams on the floor.`}>
          <button type="button" className="btn btn--ghost btn--sm">
            Run epoch
          </button>
          <Link to="/app/builder" className="btn btn--sm">
            Spawn team <Arrow />
          </Link>
        </PageHead>
      ) : (
        <>
          <PageHead title="Overview" sub={`Epoch ${BUDGET.epoch}. ${live.length} teams on the floor.`} />
          <ScheduleNote />
        </>
      )}

      {funding && <VisibilityControl />}
      {funding && <DesksPanel username={owner!} owner />}
      {viewing && <DesksPanel username={owner!} owner={false} />}

      <section className="panel stock" aria-label="Budget">
        <div className="stock__col">
          <h2 className="stock__label">Hedera budget</h2>
          <div className="stock__bar" role="img" aria-label={`${hbar} of ${BUDGET.total} HBAR allocated`}>
            {live
              .filter((t) => t.unit === 'HBAR')
              .map((t, i) => (
                <span
                  key={t.label}
                  className="stock__seg"
                  data-i={i}
                  style={{ width: `${(t.limit / BUDGET.total) * 100}%` }}
                  title={`${t.label} ${t.limit} HBAR`}
                />
              ))}
          </div>
          <p className="stock__text mono">
            {hbar} of {BUDGET.total} HBAR allocated · {BUDGET.total - hbar} unallocated
          </p>
        </div>
        <div className="stock__col">
          <h2 className="stock__label">Sepolia fleet registry</h2>
          <p className="stock__big mono">{tusd} tUSD</p>
          <p className="stock__text">Per-swap and per-day caps are enforced by the FleetGuard hook.</p>
        </div>
        <div className="stock__col">
          <h2 className="stock__label">Needs your attention</h2>
          <p className="stock__big mono">{open.length}</p>
          <Link to="/app/interventions" className="link-arrow">
            Review findings <Arrow className="btn__arrow" />
          </Link>
        </div>
      </section>

      <div className="grid-2">
        <section className="panel" aria-labelledby="ov-teams">
          <div className="panel__head">
            <h2 className="panel__title" id="ov-teams">
              Teams
            </h2>
            <Link to="/app/teams" className="link-arrow">
              All teams
            </Link>
          </div>
          <div className="table-wrap">
            <table className="table table--hover">
              <thead>
                <tr>
                  <th>Team</th>
                  <th>Status</th>
                  <th>Allowance</th>
                  <th className="num">Fitness</th>
                </tr>
              </thead>
              <tbody>
                {TEAMS.map((t) => (
                  <tr key={t.label}>
                    <td>
                      <Link to={`/app/teams/${t.label}`}>{t.label}</Link>
                    </td>
                    <td>
                      <StatusChip status={t.status} />
                    </td>
                    <td>
                      <Allowance drawn={t.drawn} limit={t.limit} unit={t.unit} />
                    </td>
                    <td className="num">{t.fitness > 0 ? '+' : ''}{t.fitness.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel" aria-labelledby="ov-board">
          <div className="panel__head">
            <h2 className="panel__title" id="ov-board">
              Fitness this epoch
            </h2>
          </div>
          <div className="panel__body panel__body--flush">
            <EpochBoard teams={TEAMS} />
          </div>
        </section>
      </div>

      <section className="panel" aria-labelledby="ov-feed">
        <div className="panel__head">
          <h2 className="panel__title" id="ov-feed">
            Live feed
          </h2>
          <Link to="/app/activity" className="link-arrow">
            Full activity <Arrow className="btn__arrow" />
          </Link>
        </div>
        <LogTable lines={ACTIVITY.slice(0, 7)} />
      </section>
    </>
  );
}
