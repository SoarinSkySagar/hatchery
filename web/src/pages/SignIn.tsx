import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import Arrow from '../components/Arrow';
import { ApiError, api, apiErrorText } from '../data/api';
import { useSession, type SignInStep, type UserStatus } from '../data/session';
import { PLATFORM_NAME, rootNameOf, usernameProblem } from '../data/username';
import { NETWORKS, WalletError, findMetaMask, metamaskDeepLink, shortAddress, type WalletKind } from '../data/wallet';

export default function SignIn() {
  const { session, checked } = useSession();

  if (!session) {
    return (
      <Frame title="Sign in" sub="Sign in with MetaMask to get your own agent tree. Testnets only: nothing here can touch real funds.">
        <WalletOptions />
      </Frame>
    );
  }
  if (!checked) {
    return (
      <Frame title="Sign in" sub="Checking your account…">
        <p className="muted" role="status">
          Asking the Hatchery API about {shortAddress(session.address)}…
        </p>
      </Frame>
    );
  }
  if (!session.username) {
    return (
      <Frame title="Choose your username" sub="One name per wallet. It becomes your root agent’s ENS name.">
        <SignupForm />
      </Frame>
    );
  }
  if (session.status === 'ready') return <Navigate to="/app" replace />;
  return (
    <Frame title="Setting up your tree" sub={`${rootNameOf(session.username)} is being created on the testnets. This takes several minutes.`}>
      <Progress username={session.username} />
    </Frame>
  );
}

function Frame({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-hero">
        <div className="container page-hero__inner">
          <h1>{title}</h1>
          <p>{sub}</p>
        </div>
      </header>
      <section className="sect">
        <div className="container connect signin">{children}</div>
      </section>
    </div>
  );
}

const HOW = [
  { what: 'MetaMask, nothing else', why: 'Pick a network and MetaMask signs a one-time message. No transaction, no gas, nothing moves.' },
  { what: 'A username on ENS', why: `Your name becomes <username>.${PLATFORM_NAME} on Sepolia, recorded against your address.` },
  { what: 'Your own tree', why: 'Its root agent gets its own Hedera testnet account and its permanent agents. From your dashboard you start an HBAR desk (Hedera) or an ETH desk (Uniswap on Sepolia), fund it with test tUSD, and pause it when you like.' },
];

function HowList() {
  return (
    <div className="connect__needs">
      <h2>How it works</h2>
      <ul className="needs">
        {HOW.map((n) => (
          <li key={n.what}>
            <strong>{n.what}</strong>
            <span>{n.why}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STEP_TEXT: Record<SignInStep, (kind: WalletKind) => string> = {
  connecting: () => 'Asking MetaMask for your account…',
  network: (k) => `Switching MetaMask to ${NETWORKS[k].add.chainName}…`,
  nonce: () => 'Getting a sign-in message…',
  signing: () => 'Sign the message in MetaMask. It costs nothing.',
  verifying: () => 'Checking the signature…',
};

function WalletOptions() {
  const { signIn } = useSession();
  const [mm, setMm] = useState<'checking' | 'present' | 'missing'>('checking');
  const [busy, setBusy] = useState<{ kind: WalletKind; step: SignInStep } | null>(null);
  const [error, setError] = useState<{ text: string; hederaHint?: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    void findMetaMask().then((p) => alive && setMm(p ? 'present' : 'missing'));
    return () => {
      alive = false;
    };
  }, []);

  async function start(kind: WalletKind) {
    setError(null);
    setBusy({ kind, step: 'connecting' });
    try {
      await signIn(kind, (step) => setBusy({ kind, step }));
      // The page re-renders from the session: username form, setup progress or the dashboard
    } catch (e) {
      if (e instanceof WalletError) setError({ text: e.message });
      else if (e instanceof ApiError && e.status === 401) setError({ text: 'The signature did not check out. Try again.' });
      else if (e instanceof ApiError && e.status === 400 && kind === 'hedera') setError({ text: e.message, hederaHint: true });
      else setError({ text: `Sign-in failed: ${apiErrorText(e)}.` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <HowList />
      <div className="connect__options panel">
        <div className="panel__head">
          <h2 className="panel__title">Choose a network</h2>
          <span className="chip chip--plain">Testnet</span>
        </div>
        <div className="panel__body connect__list">
          {mm === 'missing' && (
            <div className="signin__msg" role="note">
              <p>
                <strong>MetaMask is not installed in this browser.</strong> Hatchery signs in with MetaMask only.
              </p>
              <div className="row-actions">
                <a className="btn btn--sm" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                  Get MetaMask <Arrow />
                </a>
                <a className="btn btn--ghost btn--sm" href={metamaskDeepLink()}>
                  Open in the MetaMask app
                </a>
              </div>
            </div>
          )}
          {(Object.keys(NETWORKS) as WalletKind[]).map((k) => (
            <button
              key={k}
              type="button"
              className="wallet"
              disabled={mm !== 'present' || busy !== null}
              aria-busy={busy?.kind === k}
              onClick={() => void start(k)}
            >
              <span className="wallet__name">{NETWORKS[k].title}</span>
              <span className="wallet__sub">{NETWORKS[k].sub}</span>
              <Arrow className="wallet__arrow" />
            </button>
          ))}
          <p className="signin__status" role="status" aria-live="polite">
            {busy ? STEP_TEXT[busy.step](busy.kind) : mm === 'checking' ? 'Looking for MetaMask…' : ''}
          </p>
          {error && (
            <div className="signin__msg signin__msg--bad" role="alert">
              <p>{error.text}</p>
              {error.hederaHint && (
                <p>
                  An address gets a Hedera account the first time it receives HBAR. Send it testnet HBAR from the{' '}
                  <a href="https://portal.hedera.com/faucet" target="_blank" rel="noreferrer">
                    Hedera faucet
                  </a>
                  , then sign in again.
                </p>
              )}
            </div>
          )}
          <Link to="/app" className="wallet wallet--demo">
            <span className="wallet__name">Explore in demo mode</span>
            <span className="wallet__sub">Synthetic data, nothing to connect</span>
            <Arrow className="wallet__arrow" />
          </Link>
        </div>
      </div>
    </>
  );
}

function SignedInAs() {
  const { session, signOut } = useSession();
  if (!session) return null;
  return (
    <p className="signin__who">
      Signed in as <span className="mono">{shortAddress(session.address)}</span> on {NETWORKS[session.kind].add.chainName}
      {session.accountId ? <> (<span className="mono">{session.accountId}</span>)</> : null}.{' '}
      <button type="button" className="linkish" onClick={signOut}>
        Sign out
      </button>
    </p>
  );
}

function SignupForm() {
  const { signup } = useSession();
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = usernameProblem(name);
  const showProblem = touched && problem !== null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      await signup(name);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not claim the name: ${apiErrorText(err)}.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <HowList />
      <form className="connect__options panel" onSubmit={(e) => void submit(e)} noValidate>
        <div className="panel__head">
          <h2 className="panel__title">Your username</h2>
          <span className="chip chip--plain">Sepolia ENS</span>
        </div>
        <div className="panel__body detail-stack">
          <SignedInAs />
          <div className="field">
            <label className="field__label" htmlFor="su-name">
              Username
            </label>
            <input
              id="su-name"
              className="input input--mono"
              value={name}
              onChange={(e) => {
                setName(e.target.value.toLowerCase().replace(/\s+/g, ''));
                setTouched(true);
                setError(null);
              }}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={32}
              aria-invalid={showProblem}
              aria-describedby="su-hint su-preview"
              placeholder="alice"
            />
            <span id="su-hint" className={`field__hint ${showProblem ? 'field__hint--bad' : ''}`} aria-live="polite">
              {showProblem ? problem : '3 to 20 characters: lowercase letters, digits and hyphens, starting with a letter.'}
            </span>
          </div>
          <p className="handle" id="su-preview">
            <span className="mini">Your root agent</span>
            <span className="handle__name mono">
              <strong>{name || 'username'}</strong>.{PLATFORM_NAME}
            </span>
          </p>
          <p className="muted">
            Your name is written to ENS on Sepolia against your address, and your own root agent {name ? rootNameOf(name) : `<username>.${PLATFORM_NAME}`} is created. Then
            start a desk from your dashboard and fund it. Testnets only.
          </p>
          {error && (
            <p className="signin__msg signin__msg--bad" role="alert">
              {error}
            </p>
          )}
          <div className="row-actions">
            <button type="submit" className="btn" disabled={busy || (touched && problem !== null)}>
              {busy ? 'Claiming…' : 'Claim this name'} {!busy && <Arrow />}
            </button>
          </div>
          <p className="muted">
            Setting up takes a few minutes: your name is written to ENS on Sepolia and your root agent is created on Hedera, one
            testnet transaction at a time. You can leave the page while it runs.
          </p>
        </div>
      </form>
    </>
  );
}

interface UserRecord {
  username: string;
  rootName: string;
  status: UserStatus;
  createdAt?: string | number;
  error?: string;
}

const STEPS = [
  { title: 'Name on ENS', sub: (u: string) => `${rootNameOf(u)} on Sepolia, recorded against your address` },
  { title: 'Root account', sub: () => 'A Hedera testnet account for your root agent, with 5 HBAR for its first fees' },
  { title: 'Root agents', sub: () => 'The elder, the root’s topics and its warden, notary and embassy. No desk yet: you start one from your dashboard' },
];

/** Index of the step in progress for a status (steps before it are done). */
const currentStep = (s: UserStatus | undefined) => (s === 'spawning' ? 2 : s === 'ready' ? 3 : 0);

/** Setup takes minutes on the testnets; say so up front, with a running timer so a slow block does not look like a hang. */
function WaitNote() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - start) / 1000);
  const elapsed = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <div className="signin__msg" role="note">
      <p>
        <strong>Please wait, this takes a while.</strong> Setting up usually takes a few minutes: every step is a testnet
        transaction, and Sepolia confirms one block about every 12 seconds.
      </p>
      <p>
        You can close this page; the setup carries on, and signing in again brings you back here. Waiting for{' '}
        <span className="mono">{elapsed}</span>.
      </p>
    </div>
  );
}

function Progress({ username }: { username: string }) {
  const { session, signup, setStatus } = useSession();
  const [status, setLocal] = useState<UserStatus | undefined>(session?.status);
  const [error, setError] = useState<string | undefined>(session?.error);
  const [offline, setOffline] = useState(false);
  const [round, setRound] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const u = await api<UserRecord>(`/api/users/${encodeURIComponent(username)}`, { timeoutMs: 10000 });
        if (!alive) return;
        setOffline(false);
        setLocal(u.status);
        setError(u.error);
        setStatus(u.status, u.error); // `ready` sends the page on to the dashboard
        if (u.status === 'ready' || u.status === 'failed') return;
      } catch (e) {
        if (!alive) return;
        // 404 right after signup: the record is about to appear; anything else, the API is not answering
        setOffline(!(e instanceof ApiError && e.status === 404));
      }
      timer = setTimeout(() => void tick(), 5000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [username, round, setStatus]);

  async function retry() {
    setRetrying(true);
    setRetryError(null);
    try {
      await signup(username);
      setLocal('claiming');
      setError(undefined);
      setRound((r) => r + 1);
    } catch (e) {
      setRetryError(e instanceof ApiError ? e.message : `Retry failed: ${apiErrorText(e)}.`);
    } finally {
      setRetrying(false);
    }
  }

  const failed = status === 'failed';
  const at = currentStep(status);
  return (
    <>
      <div className="connect__needs">
        <h2>{rootNameOf(username)}</h2>
        <p className="muted">
          The platform claims your name, opens your root account and builds your root agents; you start desks yourself from the dashboard. You can leave this page: the setup carries on, and signing in again brings you back here.
        </p>
        <SignedInAs />
      </div>
      <div className="connect__options panel">
        <div className="panel__head">
          <h2 className="panel__title">Progress</h2>
          <span className={`chip ${failed ? 'chip--high' : 'chip--plain'}`}>{failed ? 'Failed' : status === 'spawning' ? 'Spawning' : 'Claiming'}</span>
        </div>
        <div className="panel__body detail-stack">
          {!failed && <WaitNote />}
          <ol className="steps">
            {STEPS.map((s, i) => {
              const state = i < at ? 'done' : i === at ? (failed ? 'failed' : 'active') : 'pending';
              return (
                <li key={s.title} className="steps__item" data-state={state}>
                  <span className="steps__mark" aria-hidden="true" />
                  <span className="steps__text">
                    <strong>{s.title}</strong>
                    <span>{s.sub(username)}</span>
                  </span>
                  <span className="sr-only">{state === 'done' ? ', done' : state === 'active' ? ', in progress' : state === 'failed' ? ', failed' : ', waiting'}</span>
                </li>
              );
            })}
          </ol>
          <p className="signin__status" role="status" aria-live="polite">
            {failed ? '' : offline ? 'The Hatchery API is not answering. Still trying every 5 seconds…' : 'Working on the testnets. Checking every 5 seconds…'}
          </p>
          {failed && (
            <div className="signin__msg signin__msg--bad" role="alert">
              <p>The setup stopped{error ? `: ${error}` : '.'}</p>
              <p>Your name stays reserved for this wallet. Retrying picks up with the same name.</p>
              {retryError && <p>{retryError}</p>}
              <div className="row-actions">
                <button type="button" className="btn btn--sm" onClick={() => void retry()} disabled={retrying}>
                  {retrying ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
