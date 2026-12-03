import { Link } from 'react-router-dom';
import Arrow from '../../components/Arrow';
import { Allowance, PageHead, StatusChip } from '../../components/bits';
import { useActions } from '../../data/actions';
import { useData } from '../../data/live';

export default function Teams() {
  const { teams: TEAMS } = useData();
  const { run, busy, enabled } = useActions();
  return (
    <>
      <PageHead title="Teams" sub="Every team, its limit, and how much of it has been drawn.">
        <Link to="/app/builder" className="btn btn--sm">
          Spawn team <Arrow />
        </Link>
      </PageHead>

      <section className="panel">
        <div className="table-wrap">
          <table className="table table--hover teams-table">
            <thead>
              <tr>
                <th>Team</th>
                <th>Status</th>
                <th>Venue</th>
                <th>Allowance</th>
                <th className="num">Fitness</th>
                <th className="num">Gen</th>
                <th>Parent</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {TEAMS.map((t) => (
                <tr key={t.label}>
                  <td>
                    <Link to={`/app/teams/${t.label}`}>{t.label}</Link>
                    <span className="cell-sub mono">{t.name}</span>
                  </td>
                  <td>
                    <StatusChip status={t.status} />
                  </td>
                  <td>{t.venue === 'hedera' ? 'Hedera' : 'Sepolia'}</td>
                  <td>
                    <Allowance drawn={t.drawn} limit={t.limit} unit={t.unit} />
                  </td>
                  <td className="num">{t.fitness > 0 ? '+' : ''}{t.fitness.toFixed(2)}</td>
                  <td className="num">{t.generation}</td>
                  <td>{t.parent ? <Link to={`/app/teams/${t.parent}`}>{t.parent}</Link> : <span className="muted">Root</span>}</td>
                  <td>
                    <div className="row-actions">
                      <Link to={`/app/teams/${t.label}`} className="btn btn--ghost btn--sm">
                        Open
                      </Link>
                      <button type="button" className="btn btn--ghost btn--sm" disabled={t.status !== 'active' || (enabled && busy)} onClick={() => void run(`/api/actions/teams/${t.label}/pause`)}>
                        Pause
                      </button>
                      <button type="button" className="btn btn--danger btn--sm" disabled={t.status === 'pruned' || (enabled && busy)} onClick={() => { if (!enabled || window.confirm(`Prune ${t.label}? Its names are removed and its funds swept back. This cannot be undone.`)) void run(`/api/actions/teams/${t.label}/prune`); }}>
                        Prune
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
