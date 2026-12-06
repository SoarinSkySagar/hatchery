import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import Logo from './Logo';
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

/**
 * The one gate in front of every /app route (ENS search and `?u=` views included): only a signed-in session with a
 * username and a finished setup gets the dashboard. Signed out, no username yet, or still setting up: /signin, which
 * shows the sign-in options, the username form or the setup progress. A stored session waits for `/api/me` first; if
 * the API cannot be reached the status stays unknown and the dashboard opens to say so.
 */
export default function AppLayout() {
  const { session, checked } = useSession();
  if (!session) return <Navigate to="/signin" replace />;
  if (!checked) {
    return (
      <p className="muted" role="status" style={{ padding: '2rem' }}>
        Checking your account…
      </p>
    );
  }
  if (!session.username || (session.status !== undefined && session.status !== 'ready')) return <Navigate to="/signin" replace />;
  return (
    <DataProvider own={session.username}>
      <Shell />
    </DataProvider>
  );
}

/** The tree could not be shown: the API is not reachable, or it has no such tree (not set up, no such user). */
function Unavailable() {
  const { rootName, problem, mode, source, leave } = useData();
  const offline = source === 'offline';
  return (
    <section className="panel" aria-labelledby="tree-missing">
      <div className="panel__head">
        <h1 className="panel__title" id="tree-missing">
          {offline ? 'Can’t reach the Hatchery API' : <span className="mono">{rootName}</span>}
        </h1>
        {offline && <span className="chip chip--high">Offline</span>}
      </div>
      <div className="panel__body detail-stack">
        <p>{problem}</p>
        {offline && <p className="muted">Nothing is shown until it answers. This page tries again every 20 seconds.</p>}
        <div className="row-actions">
          {offline && (
            <button type="button" className="btn btn--sm" onClick={() => window.location.reload()}>
              Try again
            </button>
          )}
          {mode === 'public' && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={leave}>
              Back to your tree
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Shell() {
  const { rootName, budget, source, mode, owner, leave } = useData();
  // ENS search reads every public tree, so it works whatever the state of the tree being viewed
  const anyTree = useLocation().pathname === '/app/search';
  const whose = mode === 'own' ? 'Your tree' : `${owner}’s tree`;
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
            <span className="chip chip--plain">Hedera testnet</span>
            <span className="chip chip--plain">Sepolia</span>
            {source === 'live' && <span className="chip chip--plain">Epoch {budget.epoch}</span>}
          </div>
          <div className="shell__actions">
            <SourceNote />
            {mode === 'public' && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={leave}>
                Back to your tree
              </button>
            )}
            <Account />
          </div>
        </header>
        <main id="app-main" className="shell__content">
          {anyTree ? <Outlet /> : source === 'loading' ? <p className="muted">Loading the tree…</p> : source === 'unavailable' || source === 'offline' ? <Unavailable /> : <Outlet />}
        </main>
      </div>
    </div>
  );
}
