import { Link, NavLink, Outlet } from 'react-router-dom';
import Logo from './Logo';
import Arrow from './Arrow';
import { ActionsProvider, JobNote } from '../data/actions';
import { DataProvider, SourceNote, useData } from '../data/live';

const ITEMS = [
  { to: '/app', label: 'Overview', end: true },
  { to: '/app/teams', label: 'Teams' },
  { to: '/app/tree', label: 'Agent tree' },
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
      <ActionsProvider>
        <Shell />
      </ActionsProvider>
    </DataProvider>
  );
}

function Shell() {
  const { rootName, budget, source } = useData();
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
            <span className="shell__root mono">{rootName}</span>
            <span className="chip chip--plain">Hedera testnet</span>
            <span className="chip chip--plain">Sepolia</span>
            <span className="chip chip--plain">Epoch {budget.epoch}</span>
          </div>
          <div className="shell__actions">
            <JobNote />
            <SourceNote />
            <Link to="/app/builder" className="btn btn--sm">
              Spawn team <Arrow />
            </Link>
          </div>
        </header>
        <main id="app-main" className="shell__content">
          {source === 'loading' ? <p className="muted">Loading from the engine…</p> : <Outlet />}
        </main>
      </div>
    </div>
  );
}
