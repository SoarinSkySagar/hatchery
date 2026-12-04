import { Link, useParams } from 'react-router-dom';
import Arrow from '../../components/Arrow';
import { Allowance, LogTable, PageHead, StatusChip, agentPath } from '../../components/bits';
import { useActions } from '../../data/actions';
import { useData } from '../../data/live';
import { draftFromTeam, draftToYaml } from '../../data/stack';

import { ROLE_INFO } from '../../data/rules';

const ROLE_LABEL = (r: keyof typeof ROLE_INFO) => ({ lead: 'Team lead', utility: 'Utility agent', trader: 'Trading agent', root: 'Root', elder: 'Elder' } as Record<string, string>)[r] ?? ROLE_INFO[r].title;

export default function TeamDetail() {
  const { label = '' } = useParams();
  const { findTeam, agentsForTeam, activity: ACTIVITY } = useData();
  const { run, busy, enabled } = useActions();
  const team = findTeam(label);
  const agents = agentsForTeam(team);
  const lines = ACTIVITY.filter((l) => l.agent.includes(team.label));
  const sepolia = team.venue === 'sepolia';

  return (
    <>
      <PageHead title={team.label.replace(/-/g, ' ')} sub={team.name}>
        <button type="button" className="btn btn--ghost btn--sm" disabled={enabled && (busy || team.status !== 'active')} onClick={() => void run(`/api/actions/teams/${team.label}/pause`)}>
          Pause
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          disabled={enabled && (busy || team.status !== 'active')}
          onClick={() => {
            if (!enabled) return;
            const v = window.prompt(`New limit for ${team.label} (whole ${team.unit})`, String(team.limit));
            if (v && /^\d+$/.test(v.trim())) void run(`/api/actions/teams/${team.label}/limit`, { limit: Number(v.trim()) });
          }}
        >
          Edit limit
        </button>
        <button
          type="button"
          className="btn btn--danger btn--sm"
          disabled={enabled && (busy || team.status === 'pruned')}
          onClick={() => { if (enabled && window.confirm(`Prune ${team.label}? Its names are removed and its funds swept back. This cannot be undone.`)) void run(`/api/actions/teams/${team.label}/prune`); }}
        >
          Prune
        </button>
        <Link to={agentPath(team.name)} className="btn btn--sm">
          ENS record <Arrow />
        </Link>
      </PageHead>

      <div className="chips">
        <StatusChip status={team.status} />
        <span className="chip chip--plain">{sepolia ? 'Sepolia' : 'Hedera testnet'}</span>
        <span className="chip chip--plain">Generation {team.generation}</span>
        <span className="chip chip--plain">Score by {team.score}</span>
        {team.parent && (
          <Link to={`/app/teams/${team.parent}`} className="chip chip--plain">
            Child of {team.parent}
          </Link>
        )}
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="td-allow">
          <div className="panel__head">
            <h2 className="panel__title" id="td-allow">
              Spending limit
            </h2>
          </div>
          <div className="panel__body detail-stack">
            <Allowance drawn={team.drawn} limit={team.limit} unit={team.unit} />
            <dl className="kv">
              <div>
                <dt>Per-trade cap</dt>
                <dd className="mono">
                  {team.maxTrade} {team.unit}
                </dd>
              </div>
              <div>
                <dt>Fitness</dt>
                <dd className="mono">{team.fitness > 0 ? '+' : ''}{team.fitness.toFixed(2)}</dd>
              </div>
              <div>
                <dt>Strikes</dt>
                <dd className="mono">{team.strikes} of 2</dd>
              </div>
            </dl>
            <p className="muted">{team.job}</p>
          </div>
        </section>

        <section className="panel" aria-labelledby="td-enf">
          <div className="panel__head">
            <h2 className="panel__title" id="td-enf">
              Who enforces this limit
            </h2>
          </div>
          <div className="table-wrap">
            <table className="table">
              <tbody>
                <tr>
                  <th scope="row">Hedera</th>
                  <td>{sepolia ? 'Sepolia traders do not use a Hedera allowance.' : `HBAR allowance of ${team.limit}. Over-draw fails with AMOUNT_EXCEEDS_ALLOWANCE.`}</td>
                </tr>
                <tr>
                  <th scope="row">Uniswap</th>
                  <td>{sepolia ? `FleetGuard: per-swap cap ${team.maxTrade} ${team.unit}, daily cap ${team.limit} ${team.unit}.` : 'Not registered on the Sepolia fleet registry.'}</td>
                </tr>
                <tr>
                  <th scope="row">ENS</th>
                  <td>
                    <span className="mono">limit</span> and <span className="mono">status</span> are published on the team’s name.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="panel" aria-labelledby="td-agents">
        <div className="panel__head">
          <h2 className="panel__title" id="td-agents">
            Agents
          </h2>
        </div>
        <div className="table-wrap">
          <table className="table table--hover">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Role</th>
                <th>Holds</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.name}>
                  <td className="mono">
                    <Link to={agentPath(a.name)}>{a.name}</Link>
                  </td>
                  <td>{ROLE_LABEL(a.role)}</td>
                  <td>{a.holds}</td>
                  <td>
                    <StatusChip status={a.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid-2">
        <section className="panel" aria-labelledby="td-log">
          <div className="panel__head">
            <h2 className="panel__title" id="td-log">
              Recent events
            </h2>
            <Link to="/app/activity" className="link-arrow">
              Full activity
            </Link>
          </div>
          {lines.length ? <LogTable lines={lines} compact /> : <p className="panel__body muted">No events yet. The first epoch has not run.</p>}
        </section>

        <section aria-labelledby="td-stack">
          <div className="code__bar">
            <span id="td-stack">stack.yaml</span>
            <span>hatchery.stack record</span>
          </div>
          <pre className="code" tabIndex={0}>
            <code>{draftToYaml(draftFromTeam(team))}</code>
          </pre>
        </section>
      </div>
    </>
  );
}
