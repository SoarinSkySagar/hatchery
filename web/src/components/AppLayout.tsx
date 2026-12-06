import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import Logo from './Logo';
import Arrow from './Arrow';
import Account from './Account';
import { DataProvider, SourceNote, useData } from '../data/live';
import { useSession } from '../data/session';
import { PLATFORM_NAME } from '../data/username';

const ITEMS = [
  { to: '/app', label: 'Overview', end: true },
  { to: '/app/teams', label: 'Teams' },
  { to: '/app/tree', label: 'Agent tree' },
  { to: '/app/search', label: 'ENS search' },
  { to: '/app/risk', label: 'Risk' },
  { to: '/app/proofs', label: 'Proofs' },
  { to: '/app/activity', label: 'Activity' },
  { to: '/app/interventions', label: 'Interventions' },
  { to: '/app/builder', label: 'Builder' },
  { to: '/app/settings', label: 'Settings' },
];

export default function AppLayout() {
  return (
    <DataProvider>
      <Shell />
    </DataProvider>
  );
}

/** The tree could not be shown: not set up yet, no such user, or the API is down. */
function Unavailable() {
  const { rootName, problem, mode, leave } = useData();
  const { session } = useSession();
  return (
    <section className="panel" aria-labelledby="tree-missing">
      <div className="panel__head">
        <h1 className="panel__title mono" id="tree-missing">
          {rootName}
        </h1>
      </div>
      <div className="panel__body detail-stack">
        <p>{problem}</p>
        <div className="row-actions">
          {mode === 'own' && session?.status !== 'ready' && (
            <Link to="/signin" className="btn btn--sm">
              Follow the setup <Arrow />
            </Link>
          )}
          {mode === 'public' && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={leave}>
              {session?.username ? 'Back to your tree' : 'Back to the demo'}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Shell() {
  const { rootName, budget, source, mode, owner, leave } = useData();
  const { session } = useSession();
  // ENS search reads every public tree, so it works whatever the state of the tree being viewed
  const anyTree = useLocation().pathname === '/app/search';
  const whose = mode === 'demo' ? 'Demo tree' : mode === 'own' ? 'Your tree' : `${owner}’s tree`;
  return (
    <div className="shell">
      <a href="#app-main" className="skip-link">
        Skip to content
      </a>
      <aside className="shell__side">
        <div className="shell__logo">
          <Logo to="/" />
        </div>
        <nav className="shell__nav" aria-label="Dashboard">
          {ITEMS.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.end} className="shell__link">
              {i.label}
            </NavLink>
          ))}
        </nav>
        <div className="shell__foot">
          <Link to="/how-it-works" className="shell__link shell__link--quiet">
            How it works
          </Link>
          <Link to="/api" className="shell__link shell__link--quiet">
            API and MCP
          </Link>
          <Link to="/" className="shell__link shell__link--quiet">
            Back to site
          </Link>
        </div>
      </aside>
      <div className="shell__main">
        <header className="shell__top">
          <div className="shell__ctx">
            <span className="shell__whose">{whose}</span>
            <span className="shell__root mono" title={`Root agent of this tree. ${PLATFORM_NAME} is the platform’s name, not an agent.`}>
              {rootName}
            </span>
            {mode === 'demo' && <span className="chip chip--low">Synthetic</span>}
            <span className="chip chip--plain">Hedera testnet</span>
            <span className="chip chip--plain">Sepolia</span>
            {source !== 'unavailable' && source !== 'loading' && <span className="chip chip--plain">Epoch {budget.epoch}</span>}
          </div>
          <div className="shell__actions">
            <SourceNote />
            {mode === 'public' && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={leave}>
                {session?.username ? 'Back to your tree' : 'Leave this tree'}
              </button>
            )}
            {mode === 'demo' && (
              <Link to="/app/builder" className="btn btn--sm">
                Spawn team <Arrow />
              </Link>
            )}
            <Account />
          </div>
        </header>
        <main id="app-main" className="shell__content">
          {mode === 'demo' && session && !session.username && (
            <p className="banner">
              <span>You are signed in but have no tree yet. This is synthetic demo data.</span>
              <Link to="/signin" className="link-arrow">
                Choose your username
              </Link>
            </p>
          )}
          {anyTree ? <Outlet /> : source === 'loading' ? <p className="muted">Loading the tree…</p> : source === 'unavailable' ? <Unavailable /> : <Outlet />}
        </main>
      </div>
    </div>
  );
}
