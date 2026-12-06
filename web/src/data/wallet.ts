/**
 * MetaMask, and nothing else. The provider is found through EIP-6963 (`rdns: io.metamask`); `window.ethereum` is used
 * only when it says it is MetaMask. No WalletConnect, no other wallet SDK.
 */

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, fn: (...args: unknown[]) => void): void;
  removeListener?(event: string, fn: (...args: unknown[]) => void): void;
  isMetaMask?: boolean;
}

interface Eip6963Detail {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: Eip1193;
}

declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

export type WalletKind = 'evm' | 'hedera';

export interface Network {
  kind: WalletKind;
  /** What the sign-in option is called on the page. */
  title: string;
  sub: string;
  chainId: `0x${string}`;
  /** Used with `wallet_addEthereumChain` when MetaMask does not know the chain yet. */
  add: {
    chainName: string;
    rpcUrls: string[];
    nativeCurrency: { name: string; symbol: string; decimals: number };
    blockExplorerUrls: string[];
  };
}

export const NETWORKS: Record<WalletKind, Network> = {
  evm: {
    kind: 'evm',
    title: 'MetaMask — Ethereum Sepolia',
    sub: 'Your Sepolia address owns your username on ENS',
    chainId: '0xaa36a7',
    add: {
      chainName: 'Sepolia',
      rpcUrls: ['https://rpc.sepolia.org'],
      nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
      blockExplorerUrls: ['https://sepolia.etherscan.io'],
    },
  },
  hedera: {
    kind: 'hedera',
    title: 'Hedera — MetaMask on Hedera Testnet',
    sub: 'Chain 296; the address needs a Hedera testnet account',
    chainId: '0x128',
    add: {
      chainName: 'Hedera Testnet',
      rpcUrls: ['https://testnet.hashio.io/api'],
      nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
      blockExplorerUrls: ['https://hashscan.io/testnet'],
    },
  },
};

/** A failure the page can show as is. `rejected` is true when the person said no in MetaMask. */
export class WalletError extends Error {
  constructor(message: string, readonly rejected = false) {
    super(message);
  }
}

// EIP-6963: wallets announce themselves on the window. Listen from page load so a late announcement is not missed.
let announced: Eip1193 | null = null;
const waiters = new Set<(p: Eip1193) => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', (e) => {
    const d = (e as CustomEvent<Eip6963Detail>).detail;
    if (d?.info?.rdns === 'io.metamask' && d.provider) {
      announced = d.provider;
      waiters.forEach((w) => w(d.provider));
      waiters.clear();
    }
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

/** The MetaMask provider, or null when MetaMask is not installed (waits briefly for the EIP-6963 announcement). */
export async function findMetaMask(waitMs = 500): Promise<Eip1193 | null> {
  if (announced) return announced;
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  const viaEvent = await new Promise<Eip1193 | null>((resolve) => {
    const done = (p: Eip1193 | null) => {
      waiters.delete(done as (p: Eip1193) => void);
      resolve(p);
    };
    waiters.add(done as (p: Eip1193) => void);
    setTimeout(() => done(announced), waitMs);
  });
  if (viaEvent) return viaEvent;
  return window.ethereum?.isMetaMask ? window.ethereum : null;
}

/** EIP-1193 error code, also when MetaMask wraps it (mobile puts the real code under data.originalError). */
function codeOf(e: unknown): number | undefined {
  const o = e as { code?: number; data?: { originalError?: { code?: number } } } | null;
  return o?.data?.originalError?.code ?? o?.code;
}

/** Turns a MetaMask failure into a WalletError with a message a person can act on. */
export function walletError(e: unknown, doing: string): WalletError {
  if (e instanceof WalletError) return e;
  const code = codeOf(e);
  if (code === 4001) return new WalletError(`You declined ${doing} in MetaMask.`, true);
  if (code === -32002) return new WalletError('MetaMask is already showing a request. Open MetaMask and answer it first.');
  const msg = (e as { message?: string } | null)?.message;
  return new WalletError(`MetaMask could not finish ${doing}${msg ? `: ${msg}` : '.'}`);
}

export async function requestAccount(p: Eip1193): Promise<string> {
  let accounts: unknown;
  try {
    accounts = await p.request({ method: 'eth_requestAccounts' });
  } catch (e) {
    throw walletError(e, 'connecting your account');
  }
  const a = Array.isArray(accounts) ? accounts[0] : undefined;
  if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) throw new WalletError('MetaMask did not share an account.');
  return a.toLowerCase();
}

/** Switches MetaMask to the network, adding it first when MetaMask does not know it (error 4902). */
export async function switchNetwork(p: Eip1193, net: Network): Promise<void> {
  try {
    const current = await p.request({ method: 'eth_chainId' });
    if (typeof current === 'string' && current.toLowerCase() === net.chainId) return;
  } catch {
    /* ask to switch anyway */
  }
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: net.chainId }] });
    return;
  } catch (e) {
    if (codeOf(e) !== 4902) throw walletError(e, `switching to ${net.add.chainName}`);
  }
  try {
    await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: net.chainId, ...net.add }] });
  } catch (e) {
    throw walletError(e, `adding ${net.add.chainName}`);
  }
}

/** `personal_sign` of a UTF-8 message, sent hex encoded as MetaMask recommends. */
export async function signMessage(p: Eip1193, address: string, message: string): Promise<string> {
  const hex = `0x${Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, '0')).join('')}`;
  try {
    const sig = await p.request({ method: 'personal_sign', params: [hex, address] });
    if (typeof sig !== 'string') throw new WalletError('MetaMask returned no signature.');
    return sig;
  } catch (e) {
    throw walletError(e, 'signing the sign-in message');
  }
}

/** `eth_sendTransaction` through MetaMask; resolves to the transaction hash. */
export async function sendTransaction(p: Eip1193, tx: { from: string; to: string; data?: string; value?: string; maxPriorityFeePerGas?: string; maxFeePerGas?: string }, doing: string): Promise<string> {
  const send = async () => {
    const hash = await p.request({ method: 'eth_sendTransaction', params: [tx] });
    if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new WalletError('MetaMask returned no transaction hash.');
    return hash;
  };
  try {
    try {
      return await send();
    } catch (e) {
      // 4100 "not authorized": MetaMask grants a site per network, and a network switched to inside MetaMask itself was
      // never granted to this site. Ask MetaMask to re-grant the site (its connect dialog lets the user include this
      // network), then try once more.
      if ((e as { code?: number })?.code !== 4100) throw e;
      await p.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
      return await send();
    }
  } catch (e) {
    throw walletError(e, doing);
  }
}

/** Polls for the receipt: true when it succeeded, false when it reverted, null when it is not mined within `waitMs`. */
export async function waitForReceipt(p: Eip1193, hash: string, waitMs = 60_000): Promise<boolean | null> {
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    try {
      const r = (await p.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as { status?: string } | null;
      if (r && typeof r.status === 'string') return r.status === '0x1';
    } catch {
      /* the relay is slow to know a fresh hash: keep asking */
    }
    await new Promise((res) => setTimeout(res, 2500));
  }
  return null;
}

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Opens this page inside the MetaMask mobile app (for phones without the extension). */
export function metamaskDeepLink(): string {
  return `https://metamask.app.link/dapp/${window.location.host}${window.location.pathname}`;
}
