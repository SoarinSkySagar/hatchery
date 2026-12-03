import { Link } from 'react-router-dom';
import TankField from '../scene/TankField';
import TankPlan from '../components/TankPlan';
import IncidentTape from '../components/IncidentTape';
import EpochBoard from '../components/EpochBoard';
import Arrow from '../components/Arrow';
import { INCIDENT, TEAMS } from '../data/demo';

const CHAIN_ROWS = [
  {
    chain: 'ENS',
    word: 'Who',
    text: 'Every agent is a subname. Its role, limit, lineage and full stack config are public records, so anyone can check what an agent is before trusting it.',
    spec: 'subnames · addr(2147483944) · agent-registration · agent endpoint',
  },
  {
    chain: 'Hedera',
    word: 'How much, and who may speak',
    text: 'A trader can only draw up to the allowance its parent set. Topic submit keys decide who may command and who may report. Every decision lands in a public log.',
    spec: 'HIP-336 allowances · HCS submit keys · HCS audit log',
  },
  {
    chain: 'Uniswap',
    word: 'What trades',
    text: 'On Ethereum, a v4 hook checks each swap against a fleet registry: registered, active, under the per-swap and per-day cap. A pruned agent reverts on-chain.',
    spec: 'FleetGuard beforeSwap · FleetRegistry · FleetRouter',
  },
];

const TEMPLATE_CARDS = TEAMS.filter((t) => ['loan-guardian', 'news-desk', 'eth-desk'].includes(t.label));

export default function Landing() {
  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        <TankField className="hero__canvas" />
        <div className="hero__scrim" aria-hidden="true" />
        <div className="container hero__inner">
          <div className="hero__copy">
            <h1 id="hero-title">
              Agent teams with a budget <span className="hero__em">they can’t break</span>
            </h1>
            <p className="hero__lede">
              Hatchery spawns governed teams of AI agents. ENS names every one, Hedera caps what it can spend and
              who it can talk to, and a Uniswap hook checks its trades. The agent that reads the web never touches
              money.
            </p>
            <div className="hero__actions">
              <Link to="/app/builder" className="btn">
                Spawn a team <Arrow />
              </Link>
              <Link to="/how-it-works" className="btn btn--ghost">
                How it works
              </Link>
            </div>
          </div>
        </div>
        <ul className="hero__strip" aria-label="Three chains, three jobs">
          <li>
            <strong>ENS</strong> names every agent
          </li>
          <li>
            <strong>Hedera</strong> holds budgets and carries messages
          </li>
          <li>
            <strong>Uniswap v4</strong> checks every trade on Ethereum
          </li>
        </ul>
      </section>

      <section className="sect sect--plan" aria-labelledby="plan-title">
        <div className="container">
          <header className="sect__head">
            <h2 id="plan-title">The agent that reads the web never holds money</h2>
            <p>
              Hatchery agents form a tree. Parents control children, children never control parents, and the one that
              touches raw web content has no funds to lose. Hover any tank to see what it can do and which chain says so.
            </p>
          </header>
          <TankPlan />
          <p className="sect__more">
            <Link to="/how-it-works" className="link-arrow">
              All five rules and how each is enforced <Arrow className="btn__arrow" />
            </Link>
          </p>
        </div>
      </section>

      <section className="sect sect--chains" aria-labelledby="chains-title">
        <div className="container">
          <h2 id="chains-title" className="sect__title-lg">
            Three chains, three jobs
          </h2>
          <ul className="chains">
            {CHAIN_ROWS.map((r) => (
              <li key={r.chain} className="chains__row">
                <div className="chains__who">
                  <span className="tag tag--water">{r.chain}</span>
                  <h3>{r.word}</h3>
                </div>
                <p className="chains__text">{r.text}</p>
                <p className="chains__spec mono">{r.spec}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="sect on-ink sect--incident" aria-labelledby="incident-title">
        <div className="container incident">
          <div className="incident__copy">
            <h2 id="incident-title">A bad day, replayed</h2>
            <p>
              Someone plants an instruction in a news item. The team lead’s strict schema drops it. A trader is pushed
              into an oversized trade and two different chains refuse it. The elder notices, the root decides.
            </p>
            <ul className="incident__points">
              <li>
                <strong>Hedera</strong> rejects the over-draw before any swap happens.
              </li>
              <li>
                <strong>Uniswap’s hook</strong> reverts the swap on Sepolia.
              </li>
              <li>
                <strong>The elder</strong> reports. <strong>The root</strong> pauses the team and updates its ENS status.
              </li>
            </ul>
            <Link to="/app/activity" className="btn btn--ghost">
              See the activity log <Arrow />
            </Link>
          </div>
          <IncidentTape lines={INCIDENT} />
        </div>
      </section>

      <section className="sect sect--evo" aria-labelledby="evo-title">
        <div className="container evo">
          <div className="evo__copy">
            <h2 id="evo-title">Culled, bred, repeated</h2>
            <p>
              Every epoch the root scores each team and moves the budget. Weak teams take a strike; two in a row and
              the team is removed. The strongest team spawns a mutated child.
            </p>
            <dl className="evo__steps">
              <div>
                <dt>Score</dt>
                <dd>Fitness is profit against limit, or position health for guardians.</dd>
              </div>
              <div>
                <dt>Reallocate</dt>
                <dd>Winners get a larger allowance. Everyone keeps a floor.</dd>
              </div>
              <div>
                <dt>Cull</dt>
                <dd>Allowance to zero, funds swept home, hook access removed, ENS names deleted.</dd>
              </div>
              <div>
                <dt>Breed</dt>
                <dd>A child team appears with a mutated genome and a parent record.</dd>
              </div>
            </dl>
          </div>
          <EpochBoard />
        </div>
      </section>

      <section className="sect sect--templates" aria-labelledby="tpl-title">
        <div className="container">
          <header className="sect__head sect__head--row">
            <h2 id="tpl-title">Start from a stocking sheet</h2>
            <Link to="/templates" className="link-arrow">
              All templates <Arrow className="btn__arrow" />
            </Link>
          </header>
          <ul className="sheets">
            {TEMPLATE_CARDS.map((t) => (
              <li key={t.label}>
                <Link to={`/app/builder?template=${t.label}`} className="sheet">
                  <span className="tag">{t.venue === 'hedera' ? 'Hedera testnet' : 'Sepolia'}</span>
                  <span className="sheet__name">{t.label.replace(/-/g, ' ')}</span>
                  <span className="sheet__job">{t.job}</span>
                  <span className="sheet__meta mono">
                    limit {t.limit} {t.unit} · score {t.score}
                  </span>
                  <span className="sheet__go">
                    Use this template <Arrow />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="sect sect--build" aria-labelledby="build-title">
        <div className="container build">
          <div className="build__copy">
            <h2 id="build-title">Or build your own stack</h2>
            <p>
              Pick a data source, a trading action, a venue and a limit. Point a utility agent at any URL you like,
              because it holds no money. Trading actions come only from the built-in list, so nobody ships their own
              trading code past the limits.
            </p>
            <div className="build__actions">
              <Link to="/app/builder" className="btn">
                Open the builder <Arrow />
              </Link>
              <Link to="/api" className="btn btn--ghost">
                Read the API docs
              </Link>
            </div>
          </div>
          <div className="build__code">
            <div className="code__bar">
              <span>stack.yaml</span>
              <span>stored in the team’s ENS record</span>
            </div>
            <pre className="code" tabIndex={0}>
              <code>
                <span className="c-k">team</span>: newsdesk{'\n'}
                <span className="c-k">utility</span>: {'{'} <span className="c-k">block</span>: news-api,{' '}
                <span className="c-k">every</span>: 5m {'}'}
                {'\n'}
                <span className="c-k">trader</span>:{'\n'}
                {'  '}
                <span className="c-k">block</span>: saucerswap-swap{'\n'}
                {'  '}
                <span className="c-k">maxTrade</span>: 50{'\n'}
                {'  '}
                <span className="c-k">prompt</span>: <span className="c-s">"Buy on strongly positive news"</span>
                {'\n'}
                <span className="c-k">limit</span>: 150 <span className="c-m"># HBAR, enforced by Hedera</span>
                {'\n'}
                <span className="c-k">venue</span>: hedera{'\n'}
                <span className="c-k">score</span>: pnl
              </code>
            </pre>
          </div>
        </div>
      </section>

      <section className="close" aria-labelledby="close-title">
        <div className="container close__inner">
          <h2 id="close-title">Give an agent a budget. Keep the leash.</h2>
          <div className="close__actions">
            <Link to="/app/builder" className="btn btn--ink">
              Spawn a team <Arrow />
            </Link>
            <Link to="/app" className="btn btn--ghost">
              Open the demo dashboard
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
