import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, apiErrorText } from '../data/api';
import { encodeCall, parseAmount, toQuantity } from '../data/erc20';
import { useSession } from '../data/session';
import { NETWORKS, WalletError, findMetaMask, requestAccount, sendTransaction, switchNetwork, waitForReceipt, walletError } from '../data/wallet';

/** `GET /api/u/:username/funds`. */
interface Funds {
  rootAccountId: string;
  rootEvmAddress: string;
  tusd: { free: number; allocated: number; inTraders: number };
  hbar: { root: number };
  tokenAddress: string;
  chainId: number;
}

type Asset = 'tusd' | 'hbar';
interface TxNote {
  label: string;
  hash: string;
  state: 'pending' | 'ok' | 'failed' | 'unknown';
}

const REFRESH_MS = 15_000;
const TEST_MINT = 300n * 10n ** 18n;
const HEDERA_FAUCET = 'https://portal.hedera.com/faucet';
const hashscanTx = (id: string) => `https://hashscan.io/testnet/transaction/${encodeURIComponent(id)}`;
const fmt = (n: number, max = 2) => n.toLocaleString('en-US', { maximumFractionDigits: max });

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

/**
 * "Fund your tree" (deposit model): the signed-in owner's root account, its balances, and MetaMask on Hedera Testnet
 * to mint test tUSD, deposit tUSD or HBAR to the root, plus a withdrawal of the root's free balance. Balances and the
 * root's address come from the built-in API only (never a `?api=` override: the address is where money is sent).
 */
export default function FundPanel({ username }: { username: string }) {
  const { session, signOut } = useSession();
  const [funds, setFunds] = useState<Funds | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [tx, setTx] = useState<TxNote | null>(null);
  const [walletErr, setWalletErr] = useState<string | null>(null);
  const [tusdAmount, setTusdAmount] = useState('100');
  const [hbarAmount, setHbarAmount] = useState('5');
  const [wAsset, setWAsset] = useState<Asset>('tusd');
  const [wAmount, setWAmount] = useState('');
  const [wBusy, setWBusy] = useState(false);
  const [wResult, setWResult] = useState<{ ok: boolean; text: string; txId?: string } | null>(null);

  const refresh = useCallback(() => setRound((r) => r + 1), []);

  // the owner's token goes along: a private tree's balances are served to its owner only
  const token = session?.token ?? null;
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const f = await api<Funds>(`/api/u/${encodeURIComponent(username)}/funds`, { token, timeoutMs: 15000 });
        if (!alive) return;
        setFunds(f);
        setReadError(null);
      } catch (e) {
        if (alive) setReadError(`Balances could not be read: ${apiErrorText(e)}.`);
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [username, round, token]);

  /** MetaMask on Hedera Testnet: connect, switch (adding chain 296 when needed), send, wait, refresh the balances. */
  async function send(label: string, build: (from: string, f: Funds) => { to: string; data?: string; value?: string }) {
    if (!funds) return;
    setBusy(label);
    setWalletErr(null);
    setTx(null);
    try {
      const p = await findMetaMask();
      if (!p) throw new WalletError('MetaMask is not installed in this browser.');
      const from = await requestAccount(p);
      await switchNetwork(p, NETWORKS.hedera);
      const hash = await sendTransaction(p, { from, ...build(from, funds) }, label.toLowerCase());
      setTx({ label, hash, state: 'pending' });
      const ok = await waitForReceipt(p, hash);
      setTx({ label, hash, state: ok === null ? 'unknown' : ok ? 'ok' : 'failed' });
      refresh();
    } catch (e) {
      setWalletErr(walletError(e, label.toLowerCase()).message);
    } finally {
      setBusy(null);
    }
  }

  const tusdWei = parseAmount(tusdAmount, 18);
  const hbarWei = parseAmount(hbarAmount, 18, 8); // the relay counts HBAR in 18 decimals, but nothing below a tinybar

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
    try {
      const r = await api<{ asset: Asset; amount: number; to: string; txId: string }>('/api/withdraw', { token: session.token, body: { asset: wAsset, amount, username } });
      setWResult({ ok: true, text: `Sent ${fmt(r.amount, 8)} ${r.asset === 'tusd' ? 'tUSD' : 'HBAR'} to ${r.to}.`, txId: r.txId });
      setWAmount('');
      refresh();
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

  const maxWithdraw = funds ? (wAsset === 'tusd' ? funds.tusd.free : Math.max(0, funds.hbar.root - 1)) : 0;

  return (
    <section className="panel fund" aria-labelledby="fund-title">
      <div className="panel__head">
        <h2 className="panel__title" id="fund-title">
          Fund your tree
        </h2>
        <span className="chip chip--plain">Hedera testnet only</span>
      </div>
      <div className="panel__body fund__body">
        <div className="fund__intro detail-stack">
          <p>
            Your money sits in your root agent’s own Hedera account. At the next epoch the root hands its free tUSD to your
            traders as allowances, split by reputation; HBAR pays your agents’ fees. Testnet only: tUSD is a test token
            anyone can mint.
          </p>
          {funds ? (
            <dl className="fund__ids">
              <div>
                <dt>Root account</dt>
                <dd className="mono">
                  <a href={`https://hashscan.io/testnet/account/${funds.rootAccountId}`} target="_blank" rel="noreferrer">
                    {funds.rootAccountId}
                  </a>
                  <CopyButton text={funds.rootAccountId} label="root account id" />
                </dd>
              </div>
              <div>
                <dt>Deposit address (EVM)</dt>
                <dd className="mono fund__addr">
                  <span>{funds.rootEvmAddress}</span>
                  <CopyButton text={funds.rootEvmAddress} label="deposit address" />
                </dd>
              </div>
            </dl>
          ) : (
            <p className="muted" role="status">
              {readError ?? 'Reading balances…'}
            </p>
          )}
          {funds && (
            <dl className="kv fund__kv">
              <div>
                <dt>Free tUSD</dt>
                <dd className="mono">{fmt(funds.tusd.free)}</dd>
              </div>
              <div>
                <dt>Allocated to traders</dt>
                <dd className="mono">{fmt(funds.tusd.allocated)}</dd>
              </div>
              <div>
                <dt>Held by traders</dt>
                <dd className="mono">{fmt(funds.tusd.inTraders)}</dd>
              </div>
              <div>
                <dt>Root HBAR</dt>
                <dd className="mono">{fmt(funds.hbar.root, 4)}</dd>
              </div>
            </dl>
          )}
          {funds && readError && <p className="field__hint field__hint--bad">{readError} Showing the last balances read.</p>}
        </div>

        <div className="fund__actions detail-stack">
          <h3 className="fund__sub">Deposit with MetaMask</h3>
          <p className="field__hint">
            MetaMask switches to Hedera Testnet (chain 296). Your account there pays a little HBAR in fees: get testnet HBAR
            from the{' '}
            <a href={HEDERA_FAUCET} target="_blank" rel="noreferrer">
              Hedera faucet
            </a>
            .
          </p>
          <div className="row-actions">
            <button type="button" className="btn btn--ghost btn--sm" disabled={!funds || busy !== null} onClick={() => void send('Get 300 test tUSD', (from, f) => ({ to: f.tokenAddress, data: encodeCall('mint', from, TEST_MINT) }))}>
              {busy === 'Get 300 test tUSD' ? 'Waiting for MetaMask…' : 'Get 300 test tUSD'}
            </button>
          </div>
          <div className="fund__row">
            <div className="field">
              <label className="field__label" htmlFor="fund-tusd">
                tUSD to deposit
              </label>
              <input id="fund-tusd" className="input input--mono" inputMode="decimal" value={tusdAmount} onChange={(e) => setTusdAmount(e.target.value)} aria-invalid={tusdWei === null} />
            </div>
            <button type="button" className="btn btn--sm" disabled={!funds || busy !== null || tusdWei === null} onClick={() => void send('Deposit tUSD', (_from, f) => ({ to: f.tokenAddress, data: encodeCall('transfer', f.rootEvmAddress, tusdWei!) }))}>
              {busy === 'Deposit tUSD' ? 'Waiting…' : 'Deposit tUSD'}
            </button>
          </div>
          <div className="fund__row">
            <div className="field">
              <label className="field__label" htmlFor="fund-hbar">
                HBAR to deposit
              </label>
              <input id="fund-hbar" className="input input--mono" inputMode="decimal" value={hbarAmount} onChange={(e) => setHbarAmount(e.target.value)} aria-invalid={hbarWei === null} />
            </div>
            <button type="button" className="btn btn--sm" disabled={!funds || busy !== null || hbarWei === null} onClick={() => void send('Deposit HBAR', (_from, f) => ({ to: f.rootEvmAddress, value: toQuantity(hbarWei!) }))}>
              {busy === 'Deposit HBAR' ? 'Waiting…' : 'Deposit HBAR'}
            </button>
          </div>
          <div aria-live="polite">
            {tx && (
              <p className={`signin__msg ${tx.state === 'failed' ? 'signin__msg--bad' : ''}`}>
                <span>
                  {tx.label}:{' '}
                  {tx.state === 'pending' ? 'sent, waiting for Hedera…' : tx.state === 'ok' ? 'done. Your traders get it at the next epoch.' : tx.state === 'failed' ? 'the transaction failed.' : 'sent; Hedera has not confirmed it yet.'}
                </span>
                <a className="mono fund__hash" href={hashscanTx(tx.hash)} target="_blank" rel="noreferrer">
                  {tx.hash}
                </a>
              </p>
            )}
            {walletErr && <p className="signin__msg signin__msg--bad">{walletErr}</p>}
          </div>

          <h3 className="fund__sub">Withdraw</h3>
          <form className="detail-stack" onSubmit={(e) => void withdraw(e)} noValidate>
            <div className="seg" role="group" aria-label="Asset to withdraw">
              {(['tusd', 'hbar'] as const).map((a) => (
                <button key={a} type="button" className="seg__btn" aria-pressed={wAsset === a} onClick={() => setWAsset(a)}>
                  {a === 'tusd' ? 'tUSD' : 'HBAR'}
                </button>
              ))}
            </div>
            <div className="fund__row">
              <div className="field">
                <label className="field__label" htmlFor="fund-w">
                  Amount
                </label>
                <input id="fund-w" className="input input--mono" inputMode="decimal" value={wAmount} onChange={(e) => setWAmount(e.target.value)} placeholder={funds ? `up to ${fmt(maxWithdraw, 4)}` : ''} />
              </div>
              <button type="submit" className="btn btn--ghost btn--sm" disabled={wBusy || !funds}>
                {wBusy ? 'Withdrawing…' : 'Withdraw'}
              </button>
            </div>
            <p className="field__hint">
              Only the root’s free balance can be withdrawn ({wAsset === 'tusd' ? 'tUSD allocated to traders stays with them' : 'the root keeps 1 HBAR for its fees'}). It goes to the
              wallet you signed in with.
            </p>
            <div aria-live="polite">
              {wResult && (
                <p className={`signin__msg ${wResult.ok ? '' : 'signin__msg--bad'}`}>
                  <span>{wResult.text}</span>
                  {wResult.txId && (
                    <a className="mono fund__hash" href={hashscanTx(wResult.txId)} target="_blank" rel="noreferrer">
                      {wResult.txId}
                    </a>
                  )}
                </p>
              )}
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
