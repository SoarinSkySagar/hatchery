import { Link } from 'react-router-dom';
import { PageHead, agentPath } from '../../components/bits';
import { useActions } from '../../data/actions';
import { useData } from '../../data/live';

const CHECK_LABEL: Record<string, string> = {
  'action-without-brief': 'Action with no brief',
  'draw-over-80': 'Allowance over 80 % used',
  silent: 'Agent went silent',
  'onchain-reject': 'Rejected on-chain',
};

export default function Interventions() {
  const { findings: FINDINGS, teams, source } = useData();
  const { run, dismiss, busy, enabled } = useActions();
  const teamOf = (agent: string) => teams.find((t) => agent === t.name || agent.endsWith(`.${t.name}`))?.label;
  return (
    <>
      <PageHead
        title="Interventions"
        sub="The elder reports. You and the root decide. High-severity findings pause a team automatically."
      />
      {source === 'live' && FINDINGS.length === 0 && (
        <p className="muted">No findings yet. The elder agent is not running in this build, so nothing is being checked.</p>
      )}
      <ul className="finds">
        {FINDINGS.map((f) => (
          <li key={f.id} className="find panel">
            <div className="find__main">
              <div className="find__top">
                <span className={`chip chip--${f.severity}`}>{f.severity === 'high' ? 'High' : 'Low'}</span>
                <span className="find__check">{CHECK_LABEL[f.check]}</span>
                <span className="mono find__t">{f.t}</span>
              </div>
              <p className="find__detail">{f.detail}</p>
              <p className="find__agent">
                Agent <Link to={agentPath(f.agent)} className="mono">{f.agent}</Link>
              </p>
            </div>
            <div className="find__side">
              <span className={`chip ${f.decision === 'open' ? 'chip--low' : f.decision === 'paused' ? 'chip--paused' : 'chip--plain'}`}>
                {f.decision === 'open' ? 'Open' : f.decision === 'paused' ? 'Team paused' : 'Dismissed'}
              </span>
              <div className="row-actions">
                <button type="button" className="btn btn--ghost btn--sm" disabled={f.decision !== 'open'} onClick={() => void dismiss(f.id)}>
                  Dismiss
                </button>
                <button type="button" className="btn btn--sm" disabled={f.decision !== 'open' || (enabled && (busy || !teamOf(f.agent)))} onClick={() => { const t = teamOf(f.agent); if (t) void run(`/api/actions/teams/${t}/pause`); }}>
                  Pause team
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
