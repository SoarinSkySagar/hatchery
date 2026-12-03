import { Link } from 'react-router-dom';
import Arrow from '../components/Arrow';
import { TEAMS } from '../data/demo';

const SHOWS: Record<string, string> = {
  'loan-guardian': 'A utility agent reads a lending position’s health. A trader tops up collateral from its allowance before liquidation. Larger top-ups are refused by Hedera, not by the prompt.',
  'news-desk': 'Headlines become one sentiment number inside the utility agent. The trader never sees text, so a planted instruction has nowhere to land.',
  'eth-desk': 'The only template on the Ethereum side. Every swap goes through the FleetGuard hook, which rejects over-cap, unregistered or pruned agents on-chain.',
};

const LIST = TEAMS.filter((t) => ['loan-guardian', 'news-desk', 'eth-desk'].includes(t.label));

export default function Templates() {
  return (
    <div className="page">
      <header className="page-hero">
        <div className="container page-hero__inner">
          <h1>Stocking sheets</h1>
          <p>
            Three ready-made teams. Each is a stack file: a data source, a trading action, a venue, a limit and a
            strategy prompt. Start from one and change anything.
          </p>
        </div>
      </header>

      <section className="sect">
        <div className="container">
          <ul className="tpl-list">
            {LIST.map((t) => (
              <li key={t.label} className="tpl">
                <div className="tpl__main">
                  <span className="tag">{t.venue === 'hedera' ? 'Hedera testnet' : 'Sepolia'}</span>
                  <h2 className="tpl__name">{t.label.replace(/-/g, ' ')}</h2>
                  <p className="tpl__job">{t.job}</p>
                  <p className="tpl__shows">{SHOWS[t.label]}</p>
                  <div className="tpl__actions">
                    <Link to={`/app/builder?template=${t.label}`} className="btn">
                      Use this template <Arrow />
                    </Link>
                    <Link to={`/app/teams/${t.label}`} className="btn btn--ghost">
                      Preview a running team
                    </Link>
                  </div>
                </div>
                <dl className="tpl__spec">
                  <div>
                    <dt>Utility agent</dt>
                    <dd className="mono">{t.utilityBlock}</dd>
                  </div>
                  <div>
                    <dt>Trading agent</dt>
                    <dd className="mono">{t.traderBlock}</dd>
                  </div>
                  <div>
                    <dt>Limit</dt>
                    <dd className="mono">
                      {t.limit} {t.unit}
                    </dd>
                  </div>
                  <div>
                    <dt>Per-trade cap</dt>
                    <dd className="mono">
                      {t.maxTrade} {t.unit}
                    </dd>
                  </div>
                  <div>
                    <dt>Score</dt>
                    <dd className="mono">{t.score}</dd>
                  </div>
                  <div>
                    <dt>Prompt</dt>
                    <dd>“{t.prompt}”</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="close">
        <div className="container close__inner">
          <h2>Nothing fits? Build your own</h2>
          <div className="close__actions">
            <Link to="/app/builder" className="btn btn--ink">
              Open the builder <Arrow />
            </Link>
            <Link to="/api" className="btn btn--ghost">
              Use the API
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
