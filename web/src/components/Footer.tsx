import { Link } from 'react-router-dom';
import Logo from './Logo';
import AppLink from './AppLink';

export default function Footer() {
  return (
    <footer className="footer on-ink">
      <div className="container footer__grid">
        <div className="footer__brand">
          <Logo />
          <p>
            Governed agent teams. ENS names them, Hedera holds their budgets and their conversations, a Uniswap v4
            hook checks their trades.
          </p>
          <p className="footer__fine">
            Built for ETHGlobal Agentic Markets. Runs on testnets only: Hedera testnet and Sepolia. No real funds.
          </p>
        </div>
        <nav className="footer__col" aria-label="Product">
          <h2 className="footer__head">Product</h2>
          <Link to="/how-it-works">How it works</Link>
          <Link to="/templates">Templates</Link>
          <AppLink to="/app/builder">Build a stack</AppLink>
          <Link to="/api">API and MCP</Link>
        </nav>
        <nav className="footer__col" aria-label="Dashboard">
          <h2 className="footer__head">Dashboard</h2>
          <AppLink to="/app">Overview</AppLink>
          <AppLink to="/app/teams">Teams</AppLink>
          <AppLink to="/app/activity">Activity</AppLink>
          <AppLink to="/app/interventions">Interventions</AppLink>
        </nav>
        <nav className="footer__col" aria-label="Chains">
          <h2 className="footer__head">Chains</h2>
          <a href="https://hedera.com" target="_blank" rel="noreferrer">
            Hedera
          </a>
          <a href="https://ens.domains" target="_blank" rel="noreferrer">
            ENS
          </a>
          <a href="https://docs.uniswap.org/contracts/v4/overview" target="_blank" rel="noreferrer">
            Uniswap v4
          </a>
        </nav>
      </div>
    </footer>
  );
}
