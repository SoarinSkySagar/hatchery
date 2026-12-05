/**
 * The sign-in message (EIP-4361, Sign-In with Ethereum) the API hands out, checked here before MetaMask is asked to
 * sign it: it must name this site, the connected address and the selected network, so a message meant for another
 * site (or another account or chain) is never signed.
 */

const SIWE = /^(\S+) wants you to sign in with your Ethereum account:\n(0x[0-9a-fA-F]{40})\n\nSign in to Hatchery\n\nURI: (\S+)\nVersion: 1\nChain ID: (\d+)\nNonce: ([0-9a-zA-Z]+)\nIssued At: (\S+)\nExpiration Time: (\S+)$/;

export interface Expected {
  /** `window.location.host`. */
  host: string;
  /** `window.location.origin`. */
  origin: string;
  /** The connected MetaMask account. */
  address: string;
  /** The selected network's chain id (11155111 Sepolia, 296 Hedera testnet). */
  chainId: number;
  /** The nonce the API sent with the message. */
  nonce: string;
  now?: number;
}

/** Null when the message is the sign-in message this page expects, else what is wrong with it. */
export function signInMessageProblem(message: string, want: Expected): string | null {
  const m = typeof message === 'string' ? SIWE.exec(message) : null;
  if (!m) return 'it is not a Hatchery sign-in message';
  const [, domain, address, uri, chainId, nonce, , expires] = m;
  if (domain !== want.host || uri !== want.origin) return `it is for ${domain}, not this site (${want.host})`;
  if (address!.toLowerCase() !== want.address.toLowerCase()) return 'it names another address than your MetaMask account';
  if (Number(chainId) !== want.chainId) return `it is for chain ${chainId}, not the selected network (${want.chainId})`;
  if (nonce !== want.nonce) return 'its nonce is not the one the API sent';
  const exp = Date.parse(expires!);
  if (!(exp > (want.now ?? Date.now()))) return 'it has already expired';
  return null;
}
