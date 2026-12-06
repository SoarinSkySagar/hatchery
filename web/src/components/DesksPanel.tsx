import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ApiError, api, apiErrorText } from '../data/api';
import { DESK_AGENTS, goToFunding, lowGas, lowGasText, type Desk, type DesksState } from '../data/desks';
import { useData } from '../data/live';
import { ROLE_INFO } from '../data/rules';
import Dialog from './Dialog';
import { encodeCall, parseAmount, toQuantity } from '../data/erc20';
import { useSession } from '../data/session';
import { NETWORKS, WalletError, findMetaMask, requestAccount, sendTransaction, switchNetwork, waitForReceipt, walletError } from '../data/wallet';

/**
 * Sepolia fee suggestion: 0.1 gwei tip, 0.5 gwei max. Sepolia's base fee is near zero, so a real (non-zero) tip is what
 * gets a transaction mined; a modest max keeps the balance MetaMask reserves (gas limit x max fee) small.
 */
const SEPOLIA_TIP = '0x5f5e100';
const SEPOLIA_MAX_FEE = '0x1dcd6500';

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
      <p className="action-note">
        <strong>Get 300 test tUSD</strong> mints 300 tUSD of test money (no real value) into your own wallet on {desk.network}. Costs a small fee in {gas} from your wallet.
      </p>
      <div className="row-actions">
        <button type="button" className="btn btn--ghost btn--sm" disabled={!ready} onClick={() => void send('Get 300 test tUSD', (from) => ({ to: token!, data: encodeCall('mint', from, TEST_MINT) }))}>
          {busy === 'Get 300 test tUSD' ? 'Waiting for MetaMask…' : 'Get 300 test tUSD'}
        </button>
      </div>
      <p className="action-note">
        <strong>Deposit tUSD</strong> sends tUSD from your wallet to this desk’s address on {desk.network}. It reaches your traders at the next epoch (every 30 minutes). Costs a small fee in {gas}.
      </p>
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
      <p className="action-note">
        <strong>Deposit {gas}</strong> sends {gas} from your wallet to this desk’s address on {desk.network}; it pays your agents’ {desk.venue === 'hedera' ? 'transaction fees' : 'gas'}. Costs the amount plus a small fee.
      </p>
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
      <p className="action-note">
        <strong>Withdraw</strong> sends free {wAsset === 'tusd' ? 'tUSD' : gas} from this desk’s address back to the wallet you signed in with, on {desk.network}. No wallet prompt: the desk’s root signs and pays the fee.
      </p>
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

const START_NOTE: Record<Desk['template'], string> = {
  'hbar-desk': 'creates 8 agents (desk, intel, 3 researchers, spot, perps and buyer traders) on Hedera Testnet and starts them at once.',
  'eth-desk': 'creates 7 agents (desk, intel, 3 researchers, spot and buyer traders on the Uniswap v4 pool) and your own Sepolia wallet, and starts them at once.',
};

function DeskCard({ desk, owner, onChange, onDone }: { desk: Desk; owner: boolean; onChange: (d?: Partial<Desk>) => void; onDone: (action: 'pause' | 'resume') => void }) {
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
      if (action !== 'start') onDone(action);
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
          {(desk.status === 'not started' || desk.status === 'failed') && (
            <p className="action-note">
              <strong>Start</strong> {START_NOTE[desk.template]} Free: the platform pays the setup, which takes a few minutes. Nothing trades until you fund it and the next epoch runs.
            </p>
          )}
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
              <p className="field__hint">Starting: its agents, topics, ENS names and registry caps are being set up. This takes a few minutes; you can leave the page. When it is done, this page tells you what is running and what to do next.</p>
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
            <p className="action-note">
              <strong>Pause</strong> stops this desk’s agents from researching and trading; open positions stay guarded by the stop-loss. Free, no wallet needed.
            </p>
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
            <p className="action-note">
              <strong>Resume</strong> starts this desk’s agents again: research, briefs and trading pick up at once. Free, no wallet needed.
            </p>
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

      <section className="desk-card__fund detail-stack" aria-label={`Funding of the ${desk.title}`} id={`fund-${desk.template}`} tabIndex={-1}>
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
        {balances && lowGas(desk, balances.gas) && (
          <p className="signin__msg signin__msg--bad" role="alert">
            {lowGasText(desk, balances.gas)}
          </p>
        )}
        {address && !balances && <p className="field__hint">Balances could not be read just now.</p>}
        {owner && address && <FundingActions desk={desk} onDone={() => onChange()} />}
      </section>
    </article>
  );
}

/** The agents of a desk running now, from the live tree (empty until the snapshot lists them). */
function useDeskAgents(desk: Desk | null) {
  const { desks, agents } = useData();
  if (!desk) return [];
  const node = desks.find((d) => d.venue === desk.venue);
  if (!node) return [];
  return agents.filter((a) => a.status === 'active' && (a.name === node.name || a.name.endsWith(`.${node.name}`)));
}

/** "Your HBAR desk is live": what runs now, what it does, and what to do next. */
function LiveDialog({ desk, onClose }: { desk: Desk | null; onClose: () => void }) {
  const running = useDeskAgents(desk);
  const last = useRef(desk);
  if (desk) last.current = desk;
  const d = desk ?? last.current;
  if (!d) return null;
  const gas = d.venue === 'hedera' ? 'HBAR' : 'ETH';
  const funded = !!d.funding.balances && d.funding.balances.tusdFree + d.funding.balances.tusdAllocated > 0;
  return (
    <Dialog
      open={!!desk}
      onClose={onClose}
      title={`Your ${gas} desk is live`}
      actions={
        <>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => {
              onClose();
              // after the dialog has closed and handed focus back, move to the funding block
              setTimeout(() => goToFunding(d.template), 0);
            }}
          >
            {funded ? 'See its funding' : 'Fund it now'}
          </button>
          <Link to="/app/tree" className="btn btn--ghost btn--sm" onClick={onClose}>
            Agent tree
          </Link>
          <Link to="/app/activity" className="btn btn--ghost btn--sm" onClick={onClose}>
            Activity
          </Link>
        </>
      }
    >
      <p>
        {running.length > 0 ? `${running.length} agents are running now on ${d.network}:` : `Its agents are running now on ${d.network}:`}
      </p>
      {running.length > 0 ? (
        <ul className="dialog__list">
          {running.map((a) => (
            <li key={a.name}>
              <span className="mono">{a.label}</span> <span className="muted">· {ROLE_INFO[a.role].title}</span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="dialog__list">
          {DESK_AGENTS[d.template].map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      <p>
        Researchers read the news and smart money every few minutes and post forecasts; the intel turns them into a plan and the desk briefs the traders, who trade only
        when they are confident. Every 30 minutes an epoch scores every agent and moves money by reputation.
      </p>
      <p className="dialog__next">
        <strong>Next:</strong>{' '}
        {funded
          ? 'it has tUSD, so the next epoch hands it to your traders.'
          : `nothing trades until you fund it: send tUSD (trading capital) and ${gas} (fees) on ${d.network}. Your traders get the tUSD at the next epoch.`}
      </p>
    </Dialog>
  );
}

const NOTICE = {
  pause: { title: (t: string) => `The ${t} is paused`, body: 'Its agents stopped researching and trading, and it gets no new money at the epochs. Open positions stay guarded by the stop-loss. Resume it any time.' },
  resume: { title: (t: string) => `The ${t} is running again`, body: 'Its agents are researching and briefing again, and its traders trade when they are confident. It joins the money split at the next epoch.' },
};

/**
 * "Desks" on the Overview: the HBAR desk (Hedera) and the ETH desk (Uniswap on Sepolia), their status and where their
 * money goes. The signed-in owner starts, pauses and resumes them and funds each on its own network with MetaMask;
 * anyone else sees a public tree's desks read only. A start that finishes while the page polls (starting → active)
 * opens a dialog that says what now runs and what to do next; a pause or resume says what it did.
 */
export default function DesksPanel({ username, owner, state }: { username: string; owner: boolean; state: DesksState }) {
  const { desks, readError, patch } = state;
  const [live, setLive] = useState<Desk['template'] | null>(null);
  const [notice, setNotice] = useState<{ action: 'pause' | 'resume'; title: string } | null>(null);
  const prev = useRef<Map<string, Desk['status']>>(new Map());

  // starting → active, seen by this page: the start finished
  useEffect(() => {
    if (!desks) return;
    for (const d of desks) {
      if (owner && prev.current.get(d.template) === 'starting' && d.status === 'active') setLive(d.template);
      prev.current.set(d.template, d.status);
    }
  }, [desks, owner]);

  // `/app#desk-<template>` (the Desks page's start and pause links): bring that desk's card into view once listed
  const { hash } = useLocation();
  const listed = !!desks;
  useEffect(() => {
    if (!listed || !hash.startsWith('#desk-')) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [listed, hash]);

  const liveDesk = desks?.find((d) => d.template === live) ?? null;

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
            ? 'A desk is a team of agents that trades one market. Starting it creates its agents and they begin working at once; nothing starts by itself. Each desk is funded on its own network: tUSD is its trading capital (a test token anyone can mint) and HBAR or ETH pays its agents’ fees. At the next epoch the root hands its free tUSD to that desk’s traders, split by reputation. Money never crosses networks.'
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
              <DeskCard key={d.template} desk={d} owner={owner} onChange={patch(d.template)} onDone={(action) => setNotice({ action, title: d.title })} />
            ))}
          </div>
        )}
      </div>
      {owner && <LiveDialog desk={liveDesk} onClose={() => setLive(null)} />}
      {owner && (
        <Dialog
          open={!!notice}
          onClose={() => setNotice(null)}
          title={notice ? NOTICE[notice.action].title(notice.title) : ''}
          actions={
            <button type="button" className="btn btn--sm" onClick={() => setNotice(null)}>
              OK
            </button>
          }
        >
          <p>{notice ? NOTICE[notice.action].body : ''}</p>
        </Dialog>
      )}
    </section>
  );
}

