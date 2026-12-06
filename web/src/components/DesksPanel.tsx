import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { API_URL, ApiError, api, apiErrorText, readHeaders } from '../data/api';
import { encodeCall, parseAmount, toQuantity } from '../data/erc20';
import { useSession } from '../data/session';
import { NETWORKS, WalletError, findMetaMask, requestAccount, sendTransaction, switchNetwork, waitForReceipt, walletError } from '../data/wallet';

/** Sepolia fee suggestion: 1.5 gwei tip, 3 gwei max (Sepolia's base fee is near zero, so this costs a fraction of a cent). */
const SEPOLIA_TIP = '0x59682f00';
const SEPOLIA_MAX_FEE = '0xb2d05e00';

/** One entry of `GET /api/u/:username/desks`. */
interface Desk {
  template: 'hbar-desk' | 'eth-desk';
  title: string;
  venue: 'hedera' | 'sepolia';
  network: string;
  chainId: number;
  trades: string;
  status: 'not started' | 'starting' | 'active' | 'paused' | 'failed';
  error?: string;
  funding: {
    address: string | null;
    tokens: { symbol: 'tUSD' | 'HBAR' | 'ETH'; address?: string; purpose: string }[];
    balances: { tusdFree: number; tusdAllocated: number; gas: number } | null;
  };
}

const REFRESH_MS = 15_000;
const STARTING_REFRESH_MS = 4_000;
const TEST_MINT = 300n * 10n ** 18n;
const fmt = (n: number, max = 2) => n.toLocaleString('en-US', { maximumFractionDigits: max });

/** What each desk is, in the owner's words (the API's `trades` stays the technical line). */
const PLAIN: Record<Desk['template'], string> = {
  'hbar-desk': 'Spot, perps and limit orders on HBAR (HatchAMM, HatchPerp, HatchBoard) on Hedera Testnet.',
  'eth-desk': 'Uniswap v4 pool on Ethereum Sepolia (tETH/tUSD), guarded by the FleetGuard hook.',
};

const explorer = {
  address: (d: Desk, a: string) => (d.venue === 'hedera' ? `https://hashscan.io/testnet/account/${a}` : `https://sepolia.etherscan.io/address/${a}`),
  tx: (d: Desk, id: string) => (d.venue === 'hedera' ? `https://hashscan.io/testnet/transaction/${encodeURIComponent(id)}` : `https://sepolia.etherscan.io/tx/${id}`),
  name: (d: Desk) => (d.venue === 'hedera' ? 'HashScan' : 'Etherscan'),
};
const FAUCET: Record<Desk['venue'], { name: string; url: string }> = {
  hedera: { name: 'Hedera faucet', url: 'https://portal.hedera.com/faucet' },
  sepolia: { name: 'Sepolia faucet', url: 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia' },
};

const STATUS_CHIP: Record<Desk['status'], { cls: string; text: string }> = {
  'not started': { cls: 'chip--plain', text: 'Not started' },
  starting: { cls: 'chip--paused', text: 'Starting…' },
  active: { cls: 'chip--active', text: 'Active' },
  paused: { cls: 'chip--paused', text: 'Paused' },
  failed: { cls: 'chip--stopped', text: 'Failed' },
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      window.prompt(`Copy the ${label}`, text); // clipboard blocked: let the person copy it by hand
    }
  }
  return (
    <button type="button" className="btn btn--ghost btn--sm fund__copy" onClick={() => void copy()} aria-label={`Copy the ${label}`}>
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

interface TxNote {
  label: string;
  hash: string;
  state: 'pending' | 'ok' | 'failed' | 'unknown';
}

/** The deposit, mint and withdraw controls of one desk's network (owner only). */
function FundingActions({ desk, onDone }: { desk: Desk; onDone: () => void }) {
  const { session, signOut } = useSession();
  const gas = desk.venue === 'hedera' ? 'HBAR' : 'ETH';
  const net = desk.venue === 'hedera' ? NETWORKS.hedera : NETWORKS.evm;
  const token = desk.funding.tokens.find((t) => t.symbol === 'tUSD')?.address ?? null;
  const address = desk.funding.address;
  const [busy, setBusy] = useState<string | null>(null);
  const [tx, setTx] = useState<TxNote | null>(null);
  const [walletErr, setWalletErr] = useState<string | null>(null);
  const [tusdAmount, setTusdAmount] = useState('100');
  const [gasAmount, setGasAmount] = useState(desk.venue === 'hedera' ? '5' : '0.01');
  const [wAsset, setWAsset] = useState<'tusd' | 'gas'>('tusd');
  const [wAmount, setWAmount] = useState('');
  const [wBusy, setWBusy] = useState(false);
  const [wResult, setWResult] = useState<{ ok: boolean; text: string; txId?: string } | null>(null);

  const tusdWei = parseAmount(tusdAmount, 18);
  // the Hedera relay counts HBAR in 18 decimals, but nothing below a tinybar
  const gasWei = parseAmount(gasAmount, 18, desk.venue === 'hedera' ? 8 : 18);

  /** MetaMask on the desk's network: connect, switch (adding the chain when needed), send, wait, refresh. */
  async function send(label: string, build: (from: string) => { to: string; data?: string; value?: string }) {
    setBusy(label);
    setWalletErr(null);
    setTx(null);
    try {
      const p = await findMetaMask();
      if (!p) throw new WalletError('MetaMask is not installed in this browser.');
      // Network first, then the account: MetaMask grants a site per network, so an account approved on another network
      // is "not authorized" for a transaction on the one just switched to.
      await switchNetwork(p, net);
      const from = await requestAccount(p);
      // Sepolia's base fee is near zero, so a wallet's own estimate can carry no tip; such a transaction is never mined
      // and blocks the next one ("replacement transaction underpriced"). Suggest a real tip on Sepolia.
      const fees = desk.venue === 'sepolia' ? { maxPriorityFeePerGas: SEPOLIA_TIP, maxFeePerGas: SEPOLIA_MAX_FEE } : {};
      const hash = await sendTransaction(p, { from, ...build(from), ...fees }, label.toLowerCase());
      setTx({ label, hash, state: 'pending' });
      const ok = await waitForReceipt(p, hash);
      setTx({ label, hash, state: ok === null ? 'unknown' : ok ? 'ok' : 'failed' });
      onDone();
    } catch (e) {
      setWalletErr(walletError(e, label.toLowerCase()).message);
    } finally {
      setBusy(null);
    }
  }

  async function withdraw(e: FormEvent) {
    e.preventDefault();
    if (!session) return;
    const amount = Number(wAmount);
    if (!(amount > 0)) {
      setWResult({ ok: false, text: 'Enter an amount above 0.' });
      return;
    }
    setWBusy(true);
    setWResult(null);
    const asset = wAsset === 'tusd' ? 'tusd' : desk.venue === 'hedera' ? 'hbar' : 'eth';
    try {
      const r = await api<{ asset: string; amount: number; to: string; txId: string }>('/api/withdraw', { token: session.token, body: { asset, network: desk.venue, amount } });
      setWResult({ ok: true, text: `Sent ${fmt(r.amount, 8)} ${wAsset === 'tusd' ? 'tUSD' : gas} to ${r.to}.`, txId: r.txId });
      setWAmount('');
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut();
        setWResult({ ok: false, text: 'Your sign-in expired. Sign in again.' });
      } else {
        setWResult({ ok: false, text: err instanceof ApiError ? err.message : `The withdrawal failed: ${apiErrorText(err)}.` });
      }
    } finally {
      setWBusy(false);
    }
  }

  const b = desk.funding.balances;
  const reserve = desk.venue === 'hedera' ? 1 : 0.0005;
  const maxWithdraw = b ? (wAsset === 'tusd' ? b.tusdFree : Math.max(0, b.gas - reserve)) : 0;
  const ready = !!address && !!token && busy === null;
  const id = desk.template;

  return (
    <div className="detail-stack desk-card__actions">
      <h4 className="fund__sub">Deposit with MetaMask</h4>
      <p className="field__hint">
        MetaMask switches to {desk.network} (chain {desk.chainId}). Your wallet pays a little {gas} in fees: get test {gas} from the{' '}
        <a href={FAUCET[desk.venue].url} target="_blank" rel="noreferrer">
          {FAUCET[desk.venue].name}
        </a>
        .
      </p>
      <div className="row-actions">
        <button type="button" className="btn btn--ghost btn--sm" disabled={!ready} onClick={() => void send('Get 300 test tUSD', (from) => ({ to: token!, data: encodeCall('mint', from, TEST_MINT) }))}>
          {busy === 'Get 300 test tUSD' ? 'Waiting for MetaMask…' : 'Get 300 test tUSD'}
        </button>
      </div>
      <div className="fund__row">
        <div className="field">
          <label className="field__label" htmlFor={`${id}-tusd`}>
            tUSD to deposit
          </label>
          <input id={`${id}-tusd`} className="input input--mono" inputMode="decimal" value={tusdAmount} onChange={(e) => setTusdAmount(e.target.value)} aria-invalid={tusdWei === null} />
        </div>
        <button type="button" className="btn btn--sm" disabled={!ready || tusdWei === null} onClick={() => void send('Deposit tUSD', () => ({ to: token!, data: encodeCall('transfer', address!, tusdWei!) }))}>
          {busy === 'Deposit tUSD' ? 'Waiting…' : 'Deposit tUSD'}
        </button>
      </div>
      <div className="fund__row">
        <div className="field">
          <label className="field__label" htmlFor={`${id}-gas`}>
            {gas} to deposit
          </label>
          <input id={`${id}-gas`} className="input input--mono" inputMode="decimal" value={gasAmount} onChange={(e) => setGasAmount(e.target.value)} aria-invalid={gasWei === null} />
        </div>
        <button type="button" className="btn btn--sm" disabled={!ready || gasWei === null} onClick={() => void send(`Deposit ${gas}`, () => ({ to: address!, value: toQuantity(gasWei!) }))}>
          {busy === `Deposit ${gas}` ? 'Waiting…' : `Deposit ${gas}`}
        </button>
      </div>
      <div aria-live="polite">
        {tx && (
          <p className={`signin__msg ${tx.state === 'failed' ? 'signin__msg--bad' : ''}`}>
            <span>
              {tx.label}:{' '}
              {tx.state === 'pending' ? `sent, waiting for ${desk.network}…` : tx.state === 'ok' ? 'done. Your traders get new tUSD at the next epoch.' : tx.state === 'failed' ? 'the transaction failed.' : 'sent; the network has not confirmed it yet.'}
            </span>
            <a className="mono fund__hash" href={explorer.tx(desk, tx.hash)} target="_blank" rel="noreferrer">
              {tx.hash}
            </a>
          </p>
        )}
        {walletErr && <p className="signin__msg signin__msg--bad">{walletErr}</p>}
      </div>

      <h4 className="fund__sub">Withdraw</h4>
      <form className="detail-stack" onSubmit={(e) => void withdraw(e)} noValidate>
        <div className="seg" role="group" aria-label={`Asset to withdraw from the ${desk.title}'s root`}>
          {(['tusd', 'gas'] as const).map((a) => (
            <button key={a} type="button" className="seg__btn" aria-pressed={wAsset === a} onClick={() => setWAsset(a)}>
              {a === 'tusd' ? 'tUSD' : gas}
            </button>
          ))}
        </div>
        <div className="fund__row">
          <div className="field">
            <label className="field__label" htmlFor={`${id}-w`}>
              Amount
            </label>
            <input id={`${id}-w`} className="input input--mono" inputMode="decimal" value={wAmount} onChange={(e) => setWAmount(e.target.value)} placeholder={b ? `up to ${fmt(maxWithdraw, desk.venue === 'hedera' ? 4 : 6)}` : ''} />
          </div>
          <button type="submit" className="btn btn--ghost btn--sm" disabled={wBusy || !address}>
            {wBusy ? 'Withdrawing…' : 'Withdraw'}
          </button>
        </div>
        <p className="field__hint">
          Only the free balance can be withdrawn ({wAsset === 'tusd' ? 'tUSD allocated to traders stays with them' : `the root keeps ${reserve} ${gas} for its fees`}). It goes to the address you signed in with, on {desk.network}.
        </p>
        <div aria-live="polite">
          {wResult && (
            <p className={`signin__msg ${wResult.ok ? '' : 'signin__msg--bad'}`}>
              <span>{wResult.text}</span>
              {wResult.txId && (
                <a className="mono fund__hash" href={explorer.tx(desk, wResult.txId)} target="_blank" rel="noreferrer">
                  {wResult.txId}
                </a>
              )}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}

function DeskCard({ desk, owner, onChange }: { desk: Desk; owner: boolean; onChange: (d?: Partial<Desk>) => void }) {
  const { session, signOut } = useSession();
  const [busy, setBusy] = useState<'start' | 'pause' | 'resume' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const gas = desk.venue === 'hedera' ? 'HBAR' : 'ETH';
  const chip = STATUS_CHIP[desk.status];
  const { address, balances } = desk.funding;
  const titleId = `desk-${desk.template}`;

  async function act(action: 'start' | 'pause' | 'resume') {
    if (!session) return;
    setBusy(action);
    setErr(null);
    try {
      const r = await api<{ status: Desk['status'] }>(`/api/desks/${action}`, { token: session.token, body: { template: desk.template } });
      setConfirming(false);
      onChange({ status: r.status, error: undefined });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        signOut();
        setErr('Your sign-in expired. Sign in again.');
      } else {
        setErr(e instanceof ApiError ? e.message : `That did not go through: ${apiErrorText(e)}.`);
      }
      onChange();
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="desk-card" aria-labelledby={titleId}>
      <header className="desk-card__head">
        <h3 className="desk-card__title" id={titleId}>
          {desk.title}
        </h3>
        <span className={`chip ${chip.cls}`}>{chip.text}</span>
      </header>
      <p className="desk-card__trades">{PLAIN[desk.template] ?? desk.trades}</p>
      <p className="desk-card__net mono">
        {desk.network} · chain {desk.chainId}
      </p>

      {owner && (
        <div className="desk-card__control" aria-live="polite">
          {desk.status === 'not started' && (
            <button type="button" className="btn btn--sm" disabled={busy !== null} onClick={() => void act('start')}>
              {busy === 'start' ? 'Starting…' : `Start the ${desk.title}`}
            </button>
          )}
          {desk.status === 'starting' && (
            <div className="desk-card__progress" role="status">
              <div className="bar desk-card__bar" aria-hidden="true">
                <span className="bar__fill" />
              </div>
              <p className="field__hint">Starting: its agents, topics, ENS names and registry caps are being set up. This takes a few minutes; you can leave the page.</p>
            </div>
          )}
          {desk.status === 'failed' && (
            <>
              <p className="signin__msg signin__msg--bad">{desk.error ?? 'Starting the desk failed.'}</p>
              <button type="button" className="btn btn--sm" disabled={busy !== null} onClick={() => void act('start')}>
                {busy === 'start' ? 'Retrying…' : 'Retry'}
              </button>
            </>
          )}
          {desk.status === 'active' && !confirming && (
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy !== null} onClick={() => setConfirming(true)}>
              Pause
            </button>
          )}
          {desk.status === 'active' && confirming && (
            <div className="desk-card__confirm" role="group" aria-label={`Confirm pausing the ${desk.title}`}>
              <p>Pause the {desk.title}? Its agents stop researching and trading and get no new money; open positions stay guarded by the stop-loss.</p>
              <div className="row-actions">
                <button type="button" className="btn btn--danger btn--sm" disabled={busy !== null} onClick={() => void act('pause')}>
                  {busy === 'pause' ? 'Pausing…' : 'Pause it'}
                </button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={busy !== null} onClick={() => setConfirming(false)}>
                  Keep it running
                </button>
              </div>
            </div>
          )}
          {desk.status === 'paused' && (
            <button type="button" className="btn btn--sm" disabled={busy !== null} onClick={() => void act('resume')}>
              {busy === 'resume' ? 'Resuming…' : 'Resume'}
            </button>
          )}
          {err && <p className="signin__msg signin__msg--bad">{err}</p>}
        </div>
      )}
      {!owner && desk.status === 'failed' && desk.error && <p className="field__hint">{desk.error}</p>}

      <section className="desk-card__fund detail-stack" aria-label={`Funding of the ${desk.title}`}>
        <h4 className="fund__sub">Funding</h4>
        <p className="desk-card__needs">
          Needs <strong>tUSD</strong> (trading capital) + <strong>{gas}</strong> (fees/gas) on {desk.network}.
        </p>
        {address ? (
          <dl className="fund__ids">
            <div>
              <dt>Send to, on {desk.network}</dt>
              <dd className="mono fund__addr">
                <span>{address}</span>
                <CopyButton text={address} label={`${desk.title} deposit address`} />
                <a href={explorer.address(desk, address)} target="_blank" rel="noreferrer">
                  {explorer.name(desk)}
                </a>
              </dd>
            </div>
          </dl>
        ) : (
          <p className="muted">{desk.venue === 'sepolia' ? 'Starting the ETH desk creates your own Sepolia root wallet; its address shows here.' : 'The root account is not ready yet.'}</p>
        )}
        {balances && (
          <dl className="kv fund__kv">
            <div>
              <dt>Free tUSD</dt>
              <dd className="mono">{fmt(balances.tusdFree)}</dd>
            </div>
            <div>
              <dt>Allocated</dt>
              <dd className="mono">{fmt(balances.tusdAllocated)}</dd>
            </div>
            <div>
              <dt>{gas} for fees</dt>
              <dd className="mono">{fmt(balances.gas, desk.venue === 'hedera' ? 4 : 6)}</dd>
            </div>
          </dl>
        )}
        {address && !balances && <p className="field__hint">Balances could not be read just now.</p>}
        {owner && address && <FundingActions desk={desk} onDone={() => onChange()} />}
      </section>
    </article>
  );
}

/**
 * "Desks" on the Overview: the HBAR desk (Hedera) and the ETH desk (Uniswap on Sepolia), their status and where their
 * money goes. The signed-in owner starts, pauses and resumes them and funds each on its own network with MetaMask;
 * anyone else sees a public tree's desks read only. The owner's reads (and so the deposit addresses) come from the
 * built-in API only, never a `?api=` override: an address is where money is sent.
 */
export default function DesksPanel({ username, owner }: { username: string; owner: boolean }) {
  const { session } = useSession();
  const [desks, setDesks] = useState<Desk[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  const token = owner ? session?.token ?? null : null;
  const starting = desks?.some((d) => d.status === 'starting') ?? false;

  useEffect(() => {
    let alive = true;
    const path = `/api/u/${encodeURIComponent(username)}/desks`;
    const load = async () => {
      try {
        let body: { desks: Desk[] };
        if (owner) body = await api<{ desks: Desk[] }>(path, { token, timeoutMs: 15000 });
        else {
          const r = await fetch(`${API_URL}${path}`, { headers: readHeaders(null), signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new ApiError(r.status, r.status === 404 ? 'no desks to show for this tree' : `the API answered ${r.status}`);
          body = (await r.json()) as { desks: Desk[] };
        }
        if (!alive) return;
        setDesks(body.desks);
        setReadError(null);
      } catch (e) {
        if (alive) setReadError(`The desks could not be read: ${apiErrorText(e)}.`);
      }
    };
    void load();
    const timer = setInterval(() => void load(), starting ? STARTING_REFRESH_MS : REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [username, owner, token, round, starting]);

  const patch = (template: Desk['template']) => (d?: Partial<Desk>) => {
    if (d) setDesks((cur) => cur?.map((x) => (x.template === template ? { ...x, ...d } : x)) ?? cur);
    refresh();
  };

  return (
    <section className="panel desks" aria-labelledby="desks-title">
      <div className="panel__head">
        <h2 className="panel__title" id="desks-title">
          Desks
        </h2>
        <span className="chip chip--plain">Testnets only</span>
      </div>
      <div className="panel__body detail-stack">
        <p className="desks__intro">
          {owner
            ? 'Start a desk when you want it to trade, and pause it when you don’t; nothing starts by itself. Each desk trades on its own network and is funded there: tUSD is its trading capital (a test token anyone can mint) and HBAR or ETH pays its agents’ fees. At the next epoch the root hands its free tUSD to that desk’s traders, split by reputation. Money never crosses networks.'
            : `${username}’s desks and where their money goes. Only the owner can start, pause or fund them.`}
        </p>
        {!desks && (
          <p className="muted" role="status">
            {readError ?? 'Reading the desks…'}
          </p>
        )}
        {desks && readError && <p className="field__hint field__hint--bad">{readError} Showing the last state read.</p>}
        {desks && (
          <div className="desks__grid">
            {desks.map((d) => (
              <DeskCard key={d.template} desk={d} owner={owner} onChange={patch(d.template)} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
