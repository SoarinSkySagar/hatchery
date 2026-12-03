import { Link } from 'react-router-dom';
import Arrow from '../components/Arrow';

const NEEDS = [
  { what: 'A Hedera testnet account', why: 'Funds the budget and pays fees. Testnet HBAR is free from the faucet.' },
  { what: 'A Sepolia wallet', why: 'Owns your ENS name and the Uniswap fleet registry. Use a fresh one for this.' },
  { what: 'An ENS parent name on Sepolia', why: 'Your agents become subnames of it, such as hatchery.you.eth.' },
];

export default function Connect() {
  return (
    <div className="page">
      <header className="page-hero">
        <div className="container page-hero__inner">
          <h1>Connect your wallets</h1>
          <p>Hatchery runs on testnets only. Nothing here can touch real funds.</p>
        </div>
      </header>

      <section className="sect">
        <div className="container connect">
          <div className="connect__needs">
            <h2>What you need</h2>
            <ul className="needs">
              {NEEDS.map((n) => (
                <li key={n.what}>
                  <strong>{n.what}</strong>
                  <span>{n.why}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="connect__options panel">
            <div className="panel__head">
              <h2 className="panel__title">Choose a wallet</h2>
              <span className="chip chip--plain">Testnet</span>
            </div>
            <div className="panel__body connect__list">
              <Link to="/app" className="wallet">
                <span className="wallet__name">Hedera wallet</span>
                <span className="wallet__sub">Hedera testnet account</span>
                <Arrow className="wallet__arrow" />
              </Link>
              <Link to="/app" className="wallet">
                <span className="wallet__name">Ethereum wallet</span>
                <span className="wallet__sub">Sepolia, for ENS and Uniswap</span>
                <Arrow className="wallet__arrow" />
              </Link>
              <Link to="/app" className="wallet wallet--demo">
                <span className="wallet__name">Explore in demo mode</span>
                <span className="wallet__sub">Synthetic data, nothing to connect</span>
                <Arrow className="wallet__arrow" />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
