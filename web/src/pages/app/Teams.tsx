import { Link } from 'react-router-dom';
import { Allowance, PageHead, ScheduleNote, StatusChip } from '../../components/bits';
import { useData } from '../../data/live';

export default function Teams() {
  const { teams: TEAMS } = useData();
  return (
    <>
      <PageHead title="Teams" sub="Every team, its limit, and how much of it has been drawn." />
      <ScheduleNote />
      {TEAMS.length === 0 && <p className="muted">No teams in this tree yet.</p>}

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
