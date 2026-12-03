import { Link, useParams } from 'react-router-dom';
import Arrow from '../../components/Arrow';
import { PageHead, StatusChip } from '../../components/bits';
import { ROLE_INFO } from '../../data/rules';
import { useData } from '../../data/live';

export default function AgentProfile() {
  const { name = '' } = useParams();
  const decoded = decodeURIComponent(name);
  const { findAgent, source } = useData();
  const found = findAgent(decoded);

  if (!found) {
    return (
      <>
        <PageHead title="Agent not found" sub={decoded} />
        <p>
          That name is not in the tree. It may have been pruned.{' '}
          <Link to="/app/teams" className="link-arrow">
            Back to teams
          </Link>
        </p>
      </>
    );
  }

  const { agent } = found;
  const hederaAccountId = 'hederaAccountId' in found ? found.hederaAccountId : undefined;
  const info = ROLE_INFO[agent.role];

  return (
    <>
      <PageHead title={agent.label.replace(/-/g, ' ')} sub={agent.name}>
        <button type="button" className="btn btn--ghost btn--sm">
          Copy name
        </button>
        <a
          className="btn btn--sm"
          href={`https://sepolia.app.ens.domains/${agent.name}`}
          target="_blank"
          rel="noreferrer"
        >
          View in ENS app <Arrow />
        </a>
      </PageHead>

      <div className="chips">
        <span className="tag">{info.title}</span>
        <StatusChip status={agent.status} />
        <span className="chip chip--plain">{agent.holds}</span>
        {agent.team && (
          <Link to={`/app/teams/${agent.team}`} className="chip chip--plain">
            Team {agent.team}
          </Link>
        )}
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="ap-rec">
          <div className="panel__head">
            <h2 className="panel__title" id="ap-rec">
              ENS records
            </h2>
            <span className="chip chip--plain">{source === 'live' ? 'Sepolia · live' : 'Sepolia · synthetic'}</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(agent.records).map(([k, v]) => (
                  <tr key={k}>
                    <td className="mono rec__key">{k}</td>
                    <td className="mono rec__val">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel" aria-labelledby="ap-rules">
          <div className="panel__head">
            <h2 className="panel__title" id="ap-rules">
              What this agent can do
            </h2>
          </div>
          <div className="panel__body detail-stack">
            <div>
              <h3 className="mini">Can</h3>
              <ul className="plain-list">
                {info.can.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="mini">Cannot</h3>
              <ul className="plain-list plain-list--no">
                {info.cannot.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </div>

      <section className="panel" aria-labelledby="ap-verify">
        <div className="panel__head">
          <h2 className="panel__title" id="ap-verify">
            Check it yourself
          </h2>
        </div>
        <div className="panel__body verify">
          <a className="btn btn--ghost" href={hederaAccountId ? `https://hashscan.io/testnet/account/${hederaAccountId}` : 'https://hashscan.io/testnet'} target="_blank" rel="noreferrer">
            Hedera account on HashScan <Arrow />
          </a>
          <a className="btn btn--ghost" href="https://sepolia.etherscan.io" target="_blank" rel="noreferrer">
            Registry entry on Etherscan <Arrow />
          </a>
          <Link to="/app/activity" className="btn btn--ghost">
            This agent’s log <Arrow />
          </Link>
        </div>
      </section>
    </>
  );
}
