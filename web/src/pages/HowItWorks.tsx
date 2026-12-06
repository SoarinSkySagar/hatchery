import TankPlan from '../components/TankPlan';
import Arrow from '../components/Arrow';
import { RULES, TOPICS } from '../data/rules';
import AppLink from '../components/AppLink';

const LOOP = [
  { step: 'Spawn', text: 'A stack file becomes three ENS names, three Hedera accounts, the team’s topics and a trader allowance. The trader is registered on Uniswap’s fleet registry if it trades on Sepolia.' },
  { step: 'Work', text: 'The utility agent reports. The team lead checks the report against a strict schema and forwards a brief. The trader decides, stays within its caps and acts. Every step is logged.' },
  { step: 'Watch', text: 'The elder reads every log, balance and hook event, and reports anything odd to the root. The root decides whether to intervene.' },
  { step: 'Epoch', text: 'Teams are scored, budget moves toward winners, repeat offenders are culled, and the best team spawns a mutated child.' },
];

const PLACES = [
  { where: 'Engine', holds: 'Agent code, loops and the API. Runs on a server. Everything that must be trusted is pushed down to the chains.' },
  { where: 'Hedera testnet', holds: 'Accounts, allowances, topics with submit keys, the audit log, and the Hedera-side trades.' },
  { where: 'ENS on Sepolia', holds: 'Every agent’s name and public records: role, limit, lineage, stack, addresses, registry link.' },
  { where: 'Uniswap v4 on Sepolia', holds: 'The fleet registry, the FleetGuard hook, the router and the pool the Ethereum-side agents trade in.' },
];

export default function HowItWorks() {
  return (
    <div className="page">
      <header className="page-hero">
        <div className="container page-hero__inner">
          <h1>How Hatchery works</h1>
          <p>
            An org chart that the chains enforce. Five rules decide who can control, watch and talk to whom, and each
            rule is backed by a mechanism that does not depend on an agent behaving.
          </p>
        </div>
      </header>

      <section className="sect">
        <div className="container">
          <header className="sect__head">
            <h2>The tree</h2>
            <p>One human, one root agent, one elder, and teams of two. Hover any tank.</p>
          </header>
          <TankPlan />
        </div>
      </section>

      <section className="sect sect--chains">
        <div className="container">
          <header className="sect__head">
            <h2>Five rules, three enforcers</h2>
            <p>Each row is a rule you can test. The three columns say which chain refuses to let it be broken.</p>
          </header>
          <div className="table-wrap panel">
            <table className="table rules-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Hedera</th>
                  <th>ENS</th>
                  <th>Uniswap</th>
                </tr>
              </thead>
              <tbody>
                {RULES.map((r) => (
                  <tr key={r.rule}>
                    <td>
                      <strong className="rules-table__rule">{r.rule}</strong>
                      <span className="rules-table__detail">{r.detail}</span>
                    </td>
                    <td data-label="Hedera">{r.hedera}</td>
                    <td data-label="ENS">{r.ens}</td>
                    <td data-label="Uniswap">{r.uniswap}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="sect">
        <div className="container split">
          <header className="sect__head">
            <h2>Who may post where</h2>
            <p>
              Hedera topics carry a submit key, so “who may speak” is a property of the network rather than a promise
              in a prompt. Traders only act on their parent’s commands topic.
            </p>
          </header>
          <div className="table-wrap panel">
            <table className="table">
              <thead>
                <tr>
                  <th>Topic</th>
                  <th>May post</th>
                  <th>Read by</th>
                  <th>Used for</th>
                </tr>
              </thead>
              <tbody>
                {TOPICS.map((t) => (
                  <tr key={t.topic}>
                    <td className="mono">{t.topic}</td>
                    <td>{t.who}</td>
                    <td>{t.readers}</td>
                    <td>{t.why}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="sect on-ink">
        <div className="container">
          <header className="sect__head">
            <h2>One cycle</h2>
          </header>
          <dl className="loop">
            {LOOP.map((l) => (
              <div key={l.step} className="loop__item">
                <dt>{l.step}</dt>
                <dd>{l.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="sect sect--chains">
        <div className="container">
          <header className="sect__head">
            <h2>Where things live</h2>
            <p>
              No funds move between Hedera and Sepolia. The same engine and the same ENS tree govern both sides, so
              pruning a trader removes its Hedera allowance and its Uniswap access at the same moment.
            </p>
          </header>
          <ul className="places">
            {PLACES.map((p) => (
              <li key={p.where} className="places__row">
                <span className="places__where">{p.where}</span>
                <span className="places__holds">{p.holds}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="close">
        <div className="container close__inner">
          <h2>Try the tree</h2>
          <div className="close__actions">
            <AppLink to="/app" className="btn btn--ink">
              Open your dashboard <Arrow />
            </AppLink>
            <AppLink to="/app/builder" className="btn btn--ghost">
              Spawn a team
            </AppLink>
          </div>
        </div>
      </section>
    </div>
  );
}
