import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, api } from './api';
import { signInMessageProblem } from './siwe';
import { NETWORKS, WalletError, findMetaMask, requestAccount, signMessage, switchNetwork, type WalletKind } from './wallet';

export type UserStatus = 'claiming' | 'spawning' | 'ready' | 'failed';
/** Who sees the tree on Hatchery (its ENS names stay public on chain either way). */
export type Visibility = 'public' | 'private';

/** What the API knows about the signed-in wallet. */
export interface Session {
  token: string;
  address: string;
  kind: WalletKind;
  accountId?: string;
  username: string | null;
  status?: UserStatus;
  visibility?: Visibility;
  error?: string;
}

/** Where a sign-in is, for the progress line on the page. */
export type SignInStep = 'connecting' | 'network' | 'nonce' | 'signing' | 'verifying';

interface SessionCtx {
  session: Session | null;
  /** False until `/api/me` answered once for a stored session (status unknown until then). */
  checked: boolean;
  signIn: (kind: WalletKind, onStep?: (s: SignInStep) => void) => Promise<Session>;
  signOut: () => void;
  /** POST /api/signup with the session token; also used to retry a failed signup with the same name. */
  signup: (username: string) => Promise<void>;
  /** Re-read `/api/me`. */
  refresh: () => Promise<void>;
  /** Record a status read elsewhere (the signup progress view polls `/api/users/:username`). */
  setStatus: (status: UserStatus, error?: string) => void;
  /** POST /api/me/visibility (owner only). */
  setVisibility: (visibility: Visibility) => Promise<void>;
}

const KEY = 'hatchery.session';

/** Expiry from the token payload (`{ a, k, h?, exp }`, base64url); exp in seconds or milliseconds. */
function expired(token: string): boolean {
  try {
    const b64 = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='))) as { exp?: number };
    if (typeof exp !== 'number') return false;
    return (exp < 1e12 ? exp * 1000 : exp) < Date.now();
  } catch {
    return false; // not ours to judge: the API will answer 401
  }
}

function load(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<Session>;
    if (typeof s.token !== 'string' || typeof s.address !== 'string' || (s.kind !== 'evm' && s.kind !== 'hedera')) return null;
    if (expired(s.token)) {
      localStorage.removeItem(KEY);
      return null;
    }
    return { token: s.token, address: s.address, kind: s.kind, accountId: s.accountId, username: s.username ?? null };
  } catch {
    return null; // storage blocked or garbage: signed out
  }
}

function save(s: Session | null) {
  try {
    if (!s) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ token: s.token, address: s.address, kind: s.kind, accountId: s.accountId, username: s.username }));
  } catch {
    /* storage blocked: the session lasts until the tab closes */
  }
}

interface Me {
  address: string;
  kind: WalletKind;
  accountId?: string;
  username: string | null;
  status?: UserStatus;
  visibility?: Visibility;
  error?: string;
}

const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(load);
  const [checked, setChecked] = useState(() => session === null);

  const update = useCallback((s: Session | null) => {
    save(s);
    setSession(s);
  }, []);

  const signOut = useCallback(() => {
    update(null);
    setChecked(true);
  }, [update]);

  const readMe = useCallback(
    async (token: string) => {
      try {
        const me = await api<Me>('/api/me', { token });
        setSession((cur) => {
          if (!cur || cur.token !== token) return cur;
          const next: Session = { ...cur, address: me.address ?? cur.address, kind: me.kind ?? cur.kind, accountId: me.accountId, username: me.username, status: me.status, visibility: me.visibility, error: me.error };
          save(next);
          return next;
        });
      } catch (e) {
        // A refused token means the session is over; an unreachable API keeps the stored one
        if (e instanceof ApiError && e.status === 401) {
          setSession((cur) => {
            if (cur?.token !== token) return cur;
            save(null);
            return null;
          });
        }
      } finally {
        setChecked(true);
      }
    },
    [],
  );

  const token = session?.token;
  useEffect(() => {
    if (token) void readMe(token); // on load, and whenever a new token arrives (which also follows a sign-in)
  }, [token, readMe]);

  const refresh = useCallback(async () => {
    if (session) await readMe(session.token);
  }, [session, readMe]);

  const signIn = useCallback(
    async (kind: WalletKind, onStep?: (s: SignInStep) => void) => {
      const net = NETWORKS[kind];
      onStep?.('connecting');
      const p = await findMetaMask();
      if (!p) throw new WalletError('MetaMask is not installed in this browser.');
      const address = await requestAccount(p);
      onStep?.('network');
      await switchNetwork(p, net);
      onStep?.('nonce');
      const { nonce, message } = await api<{ nonce: string; message: string }>(`/api/auth/nonce?${new URLSearchParams({ address, kind })}`);
      if (typeof message !== 'string' || !message) throw new WalletError('The API sent no sign-in message.');
      // Sign only the message this page expects: this site, this account, this network
      const problem = signInMessageProblem(message, {
        host: window.location.host, origin: window.location.origin, address, chainId: parseInt(net.chainId, 16), nonce,
      });
      if (problem) throw new WalletError(`Not signing: the sign-in message from the API is wrong (${problem}).`);
      onStep?.('signing');
      const signature = await signMessage(p, address, message);
      onStep?.('verifying');
      const v = await api<{ token: string; address: string; kind: WalletKind; accountId?: string; username: string | null }>('/api/auth/verify', {
        body: { message, signature },
      });
      const s: Session = { token: v.token, address: v.address ?? address, kind: v.kind ?? kind, accountId: v.accountId, username: v.username ?? null };
      setChecked(false);
      update(s);
      return s;
    },
    [update],
  );

  const signup = useCallback(
    async (username: string) => {
      if (!session) throw new WalletError('Sign in first.');
      try {
        const r = await api<{ username: string; status: UserStatus }>('/api/signup', { token: session.token, body: { username } });
        update({ ...session, username: r.username ?? username, status: r.status ?? 'claiming', error: undefined });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          signOut();
          throw new ApiError(401, 'Your sign-in expired. Sign in again.');
        }
        throw e;
      }
    },
    [session, update, signOut],
  );

  const setStatus = useCallback((status: UserStatus, error?: string) => {
    setSession((cur) => (cur && (cur.status !== status || cur.error !== error) ? { ...cur, status, error } : cur));
  }, []);

  const setVisibility = useCallback(
    async (visibility: Visibility) => {
      if (!session) throw new WalletError('Sign in first.');
      try {
        const r = await api<{ visibility: Visibility }>('/api/me/visibility', { token: session.token, body: { visibility } });
        setSession((cur) => (cur && cur.token === session.token ? { ...cur, visibility: r.visibility ?? visibility } : cur));
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          signOut();
          throw new ApiError(401, 'Your sign-in expired. Sign in again.');
        }
        throw e;
      }
    },
    [session, signOut],
  );

  const value = useMemo(
    () => ({ session, checked, signIn, signOut, signup, refresh, setStatus, setVisibility }),
    [session, checked, signIn, signOut, signup, refresh, setStatus, setVisibility],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSession outside SessionProvider');
  return c;
}
