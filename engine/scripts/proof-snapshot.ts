import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { createPublicClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { readEnv } from '../src/env';
import { assetId, GAS_RESERVE_HBAR } from '../src/evm/venues';
import { hAbi, hederaPublic, loadHederaConfig } from '../src/evm/hederaEvm';
import { loadFleetConfig } from '../src/evm/fleet';

/**
 * usage: tsx scripts/proof-snapshot.ts <ISO time> [<ISO time>...] [--desks a,b,c]
 * Reads every trader's capital straight from the chains at the last block at or before each time, the same parts the
 * engine counts (tUSD held + undrawn tUSD allowance from the root + HBAR above the gas reserve or tETH, at the on-chain
 * oracle price + perp equity), and prints JSON. SEPOLIA_ARCHIVE_RPC overrides the Sepolia archive endpoint. No engine state is used except the tree's list of trader addresses.
 */
const env = readEnv();
const args = process.argv.slice(2);
const deskArg = args.includes('--desks') ? args[args.indexOf('--desks') + 1]!.split(',') : null;
const times = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--desks');
if (times.length === 0) throw new Error('usage: proof-snapshot.ts <ISO time>...');

const tree = (await import('node:fs')).readFileSync(new URL('../../data/tree.json', import.meta.url), 'utf8');
const nodes = Object.values(JSON.parse(tree).nodes as Record<string, { name: string; role: string; team?: string; venue?: string; evmAddress: Hex; hederaAccountId?: string; instrument?: string }>);
const traders = nodes.filter((n) => n.role === 'trader' && (!deskArg || deskArg.includes(n.team ?? '')));

const H = loadHederaConfig();
const S = loadFleetConfig() as ReturnType<typeof loadFleetConfig> & { oracle: Hex };
const hpub = hederaPublic();
// Historical reads need an archive node; Tenderly's public gateway serves them free (publicnode wants a token).
const spub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_ARCHIVE_RPC ?? 'https://sepolia.gateway.tenderly.co') });
const hRoot = privateKeyToAccount(env.HEDERA_OPERATOR_KEY as Hex).address;
const sRoot = privateKeyToAccount(env.SEPOLIA_ROOT_KEY as Hex).address;
const ERC20 = hAbi('MockERC20'), ORACLE = hAbi('MirrorOracle'), PERP = hAbi('HatchPerp');
const w = (x: bigint) => Number(x) / 1e18;

async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= 4) throw e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
}

async function hederaBlock(sec: number) {
  const r = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/blocks?timestamp=lte:${sec}.000000000&order=desc&limit=1`);
  const b = ((await r.json()) as { blocks: { number: number; timestamp: { to: string } }[] }).blocks[0]!;
  return { number: BigInt(b.number), ts: b.timestamp.to };
}
async function sepoliaBlock(sec: number) {
  let hi = await spub.getBlockNumber();
  let lo = hi - 200_000n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if ((await retry(() => spub.getBlock({ blockNumber: mid }))).timestamp <= BigInt(sec)) lo = mid; else hi = mid - 1n;
  }
  const b = await spub.getBlock({ blockNumber: lo });
  return { number: lo, ts: String(b.timestamp) };
}

const out: unknown[] = [];
for (const iso of times) {
  const sec = Math.floor(Date.parse(iso) / 1000);
  const hb = await hederaBlock(sec);
  const sb = await sepoliaBlock(sec);
  const hr = <T>(address: Hex, abi: unknown, functionName: string, a: unknown[]) => retry(() => hpub.readContract({ address, abi: abi as never, functionName, args: a, blockNumber: hb.number } as never) as Promise<T>);
  const sr = <T>(address: Hex, abi: unknown, functionName: string, a: unknown[]) => retry(() => spub.readContract({ address, abi: abi as never, functionName, args: a, blockNumber: sb.number } as never) as Promise<T>);
  const hbarPrice = Number((await hr<[bigint, bigint]>(H.oracle, ORACLE, 'get', [assetId('HBAR')]))[0]) / 1e8;
  const ethPrice = Number((await sr<[bigint, bigint]>(S.oracle, ORACLE, 'get', [assetId('ETH')]))[0]) / 1e8;
  const rows: Record<string, unknown> = {};
  const desks: Record<string, number> = {};
  for (const t of traders) {
    const parts: Record<string, number> = {};
    if ((t.venue ?? 'hedera') === 'hedera') {
      parts.usd = w(await hr<bigint>(H.tUSD, ERC20, 'balanceOf', [t.evmAddress]));
      parts.allowance = w(await hr<bigint>(H.tUSD, ERC20, 'allowance', [hRoot, t.evmAddress]));
      const native = w(await retry(() => hpub.getBalance({ address: t.evmAddress, blockNumber: hb.number })));
      parts.hbar = Math.max(0, native - GAS_RESERVE_HBAR) * hbarPrice;
      for (const a of ['ETH', 'HBAR'] as const) parts[`perp${a}`] = Math.max(0, w(await hr<bigint>(H.perp, PERP, 'equityOf', [t.evmAddress, assetId(a)])));
    } else {
      parts.usd = w(await sr<bigint>(S.tUSD, ERC20, 'balanceOf', [t.evmAddress]));
      parts.allowance = w(await sr<bigint>(S.tUSD, ERC20, 'allowance', [sRoot, t.evmAddress]));
      parts.eth = w(await sr<bigint>(S.tETH, ERC20, 'balanceOf', [t.evmAddress])) * ethPrice;
    }
    const usd = Object.values(parts).reduce((x, y) => x + y, 0);
    rows[t.name] = { venue: t.venue ?? 'hedera', address: t.evmAddress, account: t.hederaAccountId, usd: Math.round(usd * 100) / 100, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 10000) / 10000])) };
    desks[t.team!] = Math.round(((desks[t.team!] ?? 0) + usd) * 100) / 100;
  }
  out.push({ time: iso, hedera: { block: String(hb.number), blockTime: hb.ts }, sepolia: { block: String(sb.number), blockTime: sb.ts }, prices: { HBAR: hbarPrice, ETH: ethPrice }, desks, traders: rows });
}
console.log(JSON.stringify(out, null, 2));
process.exit(0);
