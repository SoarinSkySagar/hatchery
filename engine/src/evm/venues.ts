import { AccountId, ContractExecuteTransaction, ContractId, Hbar, PrivateKey, type Client } from '@hashgraph/sdk';
import { createPublicClient, createWalletClient, encodeFunctionData, http, nonceManager, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from './sepoliaFees';
import { clientFor } from '../hedera/client';
import { createFleet, loadFleetConfig } from './fleet';
import { readUniswapPool } from './poolState';
import { hAbi, hederaPublic, hederaWallet, loadHederaConfig } from './hederaEvm';
import { withTxRetry } from './retry';

export type Asset = 'ETH' | 'HBAR';
export type VenueKind = 'hedera' | 'sepolia';
export const STALE_AFTER = 900;
/** HBAR a Hedera trader keeps for fees; not counted as capital. */
export const GAS_RESERVE_HBAR = 2;

/** A trader's key and address on a venue. On Hedera `account` is its 0.0.x id (calls go through the Hedera SDK). */
export interface TraderRef {
  key: string; // raw ECDSA private key hex
  address: Hex; // the address contracts see as msg.sender
  account?: string; // Hedera account id
}

export interface Caps {
  maxPerSwapUsd: number;
  maxPerDayUsd: number;
  maxLeverage: number;
}

/** Low-level chain access, in raw units. Tests fake this. */
export interface ChainIO {
  now(): number;
  oracle(asset: Asset): Promise<{ price1e8: bigint; updatedAt: bigint }>;
  /** Hedera: weibars through the relay (1 HBAR = 1e18). Sepolia: not valued. */
  nativeWei(addr: Hex): Promise<bigint>;
  usd(addr: Hex): Promise<bigint>;
  eth(addr: Hex): Promise<bigint>;
  /** tUSD the root still lets this trader pull. */
  allowance(addr: Hex): Promise<bigint>;
  perpEquity(addr: Hex, asset: Asset): Promise<bigint>;
  /** Open orders on the board (newest first, at most `limit`). */
  boardOrders?(limit: number): Promise<{ id: bigint; sell: Hex; buy: Hex; remaining: bigint; price1e18: bigint; expiry: bigint; open: boolean }[]>;
  boardTokens?: { asset: Hex; usd: Hex };
  /** Quote-side (tUSD) liquidity of the spot pool, in tUSD wei. */
  poolDepth?(): Promise<bigint>;
  perpPosition?(addr: Hex, asset: Asset): Promise<{ isLong: boolean; margin: bigint; size: bigint } | null>;
  /** Margin this agent may still open today under the registry's daily cap (wei of tUSD). */
  perpDailyLeft?(addr: Hex): Promise<bigint>;
  /** Input the swap guard still allows this agent today (wei of whichever token goes in: the guard adds them up). */
  swapDailyLeft?(addr: Hex): Promise<bigint>;
  write: {
    approveTrader(addr: Hex, usdWei: bigint): Promise<string>;
    draw(t: TraderRef, usdWei: bigint): Promise<string>;
    /** Send tUSD from the trader back to the root. */
    refund(t: TraderRef, usdWei: bigint): Promise<string>;
    spot(t: TraderRef, side: 'buy' | 'sell', usdWei: bigint, assetWei: bigint): Promise<string>;
    perpOpen(t: TraderRef, asset: Asset, isLong: boolean, marginWei: bigint, levX100: bigint): Promise<string>;
    perpClose(t: TraderRef, asset: Asset): Promise<string>;
    boardFill?(t: TraderRef, id: bigint, buyWei: bigint): Promise<string>;
    register(addr: Hex, maxPerSwapWei: bigint, maxPerDayWei: bigint, levX100: bigint): Promise<void>;
    deactivate(addr: Hex): Promise<void>;
  };
}

export interface VenuePort {
  kind: VenueKind;
  asset: Asset;
  price(asset?: Asset): Promise<{ price: number; stale: boolean }>;
  allow(addr: Hex, usd: number): Promise<string>;
  remaining(addr: Hex): Promise<number>;
  draw(t: TraderRef, usd: number): Promise<string>;
  /** Return `usd` of tUSD cash to the root (used when a trader's share shrinks). */
  refund(t: TraderRef, usd: number): Promise<string>;
  /** buy = USD into the asset; sell = asset worth `usd` back into USD. */
  spot(t: TraderRef, side: 'buy' | 'sell', usd: number): Promise<string>;
  perpOpen(t: TraderRef, asset: Asset, isLong: boolean, marginUsd: number, leverage: number): Promise<string>;
  perpClose(t: TraderRef, asset: Asset): Promise<string>;
  /** Quote-side liquidity (USD) behind spot trades here, to cap trade size. */
  depthUsd?(): Promise<number>;
  /** Cheapest open board order selling the asset for tUSD at or below `maxPriceUsd` (tUSD per unit), if the venue has a board. */
  bestAsk?(maxPriceUsd: number): Promise<{ id: bigint; priceUsd: number; remainingAsset: number } | null>;
  /** Fill part of a board order paying `usd` tUSD. */
  boardFill?(t: TraderRef, id: bigint, usd: number): Promise<string>;
  /** The trader's open perp position on an asset, in USD, or null. */
  position(addr: Hex, asset: Asset): Promise<{ isLong: boolean; margin: number; size: number } | null>;
  /** USD of perp margin the chain still allows this agent to open today (null when the venue has no perps). */
  perpDailyLeft?(addr: Hex): Promise<number | null>;
  /** Token units of swap input the guard still allows today (null when the venue has no swap guard). */
  swapDailyLeft?(addr: Hex): Promise<number | null>;
  /** Capital in USD: holdings + undrawn allowance + perp equity (a losing position counts as 0, never below). */
  value(addr: Hex): Promise<{ usd: number; parts: Record<string, number> }>;
  registerAgent(addr: Hex, caps: Caps): Promise<void>;
  deactivate(addr: Hex): Promise<void>;
}

const toWei = (usd: number) => parseEther(Math.max(0, usd).toFixed(12));
const fromWei = (x: bigint) => Number(x) / 1e18;

export function makeVenue(kind: VenueKind, io: ChainIO): VenuePort {
  const asset: Asset = kind === 'hedera' ? 'HBAR' : 'ETH';
  const price = async (a: Asset = asset) => {
    const o = await io.oracle(a);
    const p = Number(o.price1e8) / 1e8;
    return { price: p, stale: !(p > 0) || io.now() - Number(o.updatedAt) > STALE_AFTER };
  };
  return {
    kind,
    asset,
    price,
    allow: (addr, usd) => io.write.approveTrader(addr, toWei(usd)),
    remaining: async (addr) => fromWei(await io.allowance(addr)),
    draw: (t, usd) => io.write.draw(t, toWei(usd)),
    refund: (t, usd) => io.write.refund(t, toWei(usd)),
    async spot(t, side, usd) {
      const p = (await price()).price;
      return io.write.spot(t, side, toWei(usd), toWei(p > 0 ? usd / p : 0));
    },
    async perpOpen(t, a, isLong, marginUsd, leverage) {
      if (kind === 'sepolia') throw new Error('no perps on sepolia');
      return io.write.perpOpen(t, a, isLong, toWei(marginUsd), BigInt(Math.round(leverage * 100)));
    },
    async perpClose(t, a) {
      if (kind === 'sepolia') throw new Error('no perps on sepolia');
      return io.write.perpClose(t, a);
    },
    ...(io.poolDepth ? { depthUsd: async () => fromWei(await io.poolDepth!()) } : {}),
    ...(kind === 'sepolia' && io.boardOrders && io.boardTokens && io.write.boardFill
      ? {
          async bestAsk(maxPriceUsd: number) {
            const { asset: tok, usd } = io.boardTokens!;
            const t = io.now();
            const asks = (await io.boardOrders!(50))
              .filter((o) => o.open && o.sell.toLowerCase() === tok.toLowerCase() && o.buy.toLowerCase() === usd.toLowerCase() && Number(o.expiry) > t && o.remaining > 0n)
              .map((o) => ({ id: o.id, priceUsd: Number(o.price1e18) / 1e18, remainingAsset: Number(o.remaining) / 1e18 }))
              .filter((o) => o.priceUsd <= maxPriceUsd)
              .sort((a, b) => a.priceUsd - b.priceUsd);
            return asks[0] ?? null;
          },
          boardFill: (t: TraderRef, id: bigint, usdAmt: number) => io.write.boardFill!(t, id, toWei(usdAmt)),
        }
      : {}),
    async perpDailyLeft(addr) {
      if (kind === 'sepolia' || !io.perpDailyLeft) return null;
      return fromWei(await io.perpDailyLeft(addr));
    },
    async swapDailyLeft(addr) {
      return io.swapDailyLeft ? fromWei(await io.swapDailyLeft(addr)) : null;
    },
    async position(addr, a) {
      if (kind === 'sepolia' || !io.perpPosition) return null;
      const p = await io.perpPosition(addr, a);
      return p && p.margin > 0n ? { isLong: p.isLong, margin: fromWei(p.margin), size: fromWei(p.size) } : null;
    },
    async value(addr) {
      const [usd, allowance] = await Promise.all([io.usd(addr), io.allowance(addr)]);
      const parts: Record<string, number> = { usd: fromWei(usd), allowance: fromWei(allowance) };
      if (kind === 'hedera') {
        const hbar = Math.max(0, fromWei(await io.nativeWei(addr)) - GAS_RESERVE_HBAR);
        parts.hbar = hbar * (await price('HBAR')).price;
        for (const a of ['ETH', 'HBAR'] as const) parts[`perp${a}`] = Math.max(0, fromWei(await io.perpEquity(addr, a)));
      } else {
        parts.eth = fromWei(await io.eth(addr)) * (await price('ETH')).price;
      }
      const total = Object.values(parts).reduce((x, y) => x + y, 0);
      return { usd: Number.isFinite(total) ? total : 0, parts };
    },
    registerAgent: (addr, c) => io.write.register(addr, toWei(c.maxPerSwapUsd), toWei(c.maxPerDayUsd), BigInt(Math.round(c.maxLeverage * 100))),
    deactivate: (addr) => io.write.deactivate(addr),
  };
}

// ---------------- live chain IO ----------------

const ERC20 = hAbi('MockERC20');
const ORACLE = hAbi('MirrorOracle');
const AMM = hAbi('HatchAMM');
const PERP = hAbi('HatchPerp');
const REGISTRY = hAbi('FleetRegistry');
const BOARD = hAbi('HatchBoard');
const GUARD = hAbi('FleetGuard');
import { keccak256, toHex } from 'viem';
export const assetId = (a: Asset): Hex => keccak256(toHex(a));
const now = () => Math.floor(Date.now() / 1000);

/** Low-level Hedera EVM access, injectable so tests can check who signs what without a network. */
export interface HederaLow {
  /** A write signed by the operator through the JSON-RPC relay (viem); resolves to the tx hash. */
  evmWrite(address: Hex, abi: unknown, functionName: string, args: unknown[]): Promise<string>;
  /** A contract call sent with the Hedera SDK, paid and signed by `accountId` with `key`. */
  sdkCall(accountId: string, key: PrivateKey, address: Hex, abi: unknown, functionName: string, args: unknown[], hbar?: number): Promise<string>;
  read<T>(address: Hex, abi: unknown, functionName: string, args?: unknown[]): Promise<T>;
}

export function liveHederaLow(env: Record<string, string>): HederaLow {
  const pub = hederaPublic();
  const { account: op, wallet } = hederaWallet(env.HEDERA_OPERATOR_KEY as Hex);
  return {
    async evmWrite(address, abi, functionName, args) {
      const h = await withTxRetry(op.address, () => wallet.writeContract({ address, abi: abi as never, functionName, args, account: op, chain: wallet.chain } as never), 8, false);
      const r = await pub.waitForTransactionReceipt({ hash: h });
      if (r.status !== 'success') throw new Error(`reverted ${h}`);
      return h;
    },
    async sdkCall(accountId, key, address, abi, functionName, args, hbar = 0) {
      const client: Client = clientFor(accountId, key);
      try {
        const tx = new ContractExecuteTransaction()
          .setContractId(ContractId.fromEvmAddress(0, 0, address))
          .setGas(800_000)
          .setFunctionParameters(Buffer.from(encodeFunctionData({ abi: abi as never, functionName, args } as never).slice(2), 'hex'));
        if (hbar > 0) tx.setPayableAmount(Hbar.fromTinybars(Math.floor(hbar * 1e8)));
        const res = await tx.execute(client);
        const receipt = await res.getReceipt(client);
        if (receipt.status.toString() !== 'SUCCESS') throw new Error(`hedera call ${functionName}: ${receipt.status}`);
        return res.transactionId.toString();
      } finally {
        client.close();
      }
    },
    // the Hedera JSON-RPC relay fails reads transiently ("reverted" with a request id), so retry a few times
    async read<T>(address: Hex, abi: unknown, functionName: string, args: unknown[] = []): Promise<T> {
      for (let i = 0; ; i++) {
        try {
          return (await pub.readContract({ address, abi: abi as never, functionName, args } as never)) as T;
        } catch (e) {
          if (i >= 3) throw e;
          await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
        }
      }
    },
  };
}

/**
 * Hedera EVM. Traders call contracts through the Hedera SDK. The root's own money moves (tUSD approvals to traders)
 * are signed by the root: the operator through viem by default, or a user's root account (`root`, v3) through the
 * Hedera SDK, whose address on the EVM is its long-zero address. Registry and leverage writes stay with the operator,
 * which owns those contracts (`onlyOwner`).
 */
export function hederaIO(env: Record<string, string>, root?: { accountId: string; key: PrivateKey }, low: HederaLow = liveHederaLow(env)): ChainIO {
  const cfg = loadHederaConfig();
  const pub = hederaPublic();
  const rootAddress: Hex = root ? longZeroAddress(root.accountId) : privateKeyToAccount(env.HEDERA_OPERATOR_KEY as Hex).address;
  const rootWrite = (address: Hex, abi: unknown, functionName: string, args: unknown[]) =>
    root ? low.sdkCall(root.accountId, root.key, address, abi, functionName, args) : low.evmWrite(address, abi, functionName, args);
  const adminWrite = (address: Hex, abi: unknown, functionName: string, args: unknown[]) => low.evmWrite(address, abi, functionName, args);
  const call = (t: TraderRef, address: Hex, abi: unknown, functionName: string, args: unknown[], hbar = 0) => {
    if (!t.account) throw new Error('hedera trader needs its account id');
    return low.sdkCall(t.account, PrivateKey.fromStringECDSA(t.key.replace(/^0x/, '')), address, abi, functionName, args, hbar);
  };
  const read = <T>(address: Hex, abi: unknown, functionName: string, args: unknown[] = []): Promise<T> => low.read<T>(address, abi, functionName, args);
  const ensureApproved = async (t: TraderRef, spender: Hex, amt: bigint) => {
    const a = await read<bigint>(cfg.tUSD, ERC20, 'allowance', [t.address, spender]);
    if (a < amt) await call(t, cfg.tUSD, ERC20, 'approve', [spender, 2n ** 255n]);
  };
  return {
    now,
    oracle: async (a) => {
      const [p, at] = await read<[bigint, bigint]>(cfg.oracle, ORACLE, 'get', [assetId(a)]);
      return { price1e8: p, updatedAt: at };
    },
    nativeWei: (addr) => pub.getBalance({ address: addr }),
    usd: (addr) => read<bigint>(cfg.tUSD, ERC20, 'balanceOf', [addr]),
    eth: async () => 0n,
    allowance: (addr) => read<bigint>(cfg.tUSD, ERC20, 'allowance', [rootAddress, addr]),
    perpEquity: (addr, a) => read<bigint>(cfg.perp, PERP, 'equityOf', [addr, assetId(a)]),
    poolDepth: () => read<bigint>(cfg.amm, AMM, 'reserveUsd'),
    perpDailyLeft: async (addr) => {
      // same day number the contract uses (block.timestamp / 1 days); the chain clock is within seconds of ours
      const day = BigInt(Math.floor(Date.now() / 1000 / 86400));
      const [, , maxPerDay] = await read<[boolean, bigint, bigint]>(cfg.registry, REGISTRY, 'agents', [addr]);
      const spent = await read<bigint>(cfg.perp, PERP, 'spent', [addr, day]);
      return maxPerDay > spent ? maxPerDay - spent : 0n;
    },
    perpPosition: async (addr, a) => {
      const [isLong, margin, size] = await read<[boolean, bigint, bigint, bigint]>(cfg.perp, PERP, 'positionOf', [addr, assetId(a)]);
      return { isLong, margin, size };
    },
    write: {
      approveTrader: (addr, amt) => rootWrite(cfg.tUSD, ERC20, 'approve', [addr, amt]),
      draw: (t, amt) => call(t, cfg.tUSD, ERC20, 'transferFrom', [rootAddress, t.address, amt]),
      refund: (t, amt) => call(t, cfg.tUSD, ERC20, 'transfer', [rootAddress, amt]),
      async spot(t, side, usdWei, assetWei) {
        if (side === 'buy') {
          await ensureApproved(t, cfg.amm, usdWei);
          return call(t, cfg.amm, AMM, 'swapUsdForHbar', [usdWei, 0n]);
        }
        return call(t, cfg.amm, AMM, 'swapHbarForUsd', [0n], Number(assetWei) / 1e18);
      },
      async perpOpen(t, a, isLong, margin, lev) {
        await ensureApproved(t, cfg.perp, margin);
        return call(t, cfg.perp, PERP, 'open', [assetId(a), isLong, margin, lev]);
      },
      perpClose: (t, a) => call(t, cfg.perp, PERP, 'close', [assetId(a)]),
      async register(addr, perSwap, perDay, lev) {
        await adminWrite(cfg.registry, REGISTRY, 'setAgent', [addr, true, perSwap, perDay]);
        await adminWrite(cfg.perp, PERP, 'setMaxLeverage', [addr, lev]);
      },
      async deactivate(addr) {
        const [, s, d] = await read<[boolean, bigint, bigint]>(cfg.registry, REGISTRY, 'agents', [addr]);
        await adminWrite(cfg.registry, REGISTRY, 'setAgent', [addr, false, s, d]);
      },
    },
  };
}

/** The address Hedera contracts see for an account without an EVM alias (our KeyList-controlled traders). */
export const longZeroAddress = (accountId: string): Hex => `0x${AccountId.fromString(accountId).toSolidityAddress()}` as Hex;

/** Low-level Sepolia access, injectable so tests can check who signs what without a network. */
export interface SepoliaLow {
  /** A contract write signed by `key` (0x hex); resolves to the tx hash once mined (throws when it reverted). */
  write(key: Hex, address: Hex, abi: unknown, functionName: string, args: unknown[]): Promise<string>;
  read<T>(address: Hex, abi: unknown, functionName: string, args?: unknown[]): Promise<T>;
  ethBalance(address: Hex): Promise<bigint>;
  /** Native ETH from `key`'s address to `to`, once mined. */
  sendEth(key: Hex, to: Hex, wei: bigint): Promise<string>;
  /** Quote-side (tUSD) liquidity of the Uniswap v4 pool, in wei. */
  poolDepth(): Promise<bigint>;
  /** FleetGuard registry writes (the platform wallet owns the registry) and the agent-side swap through FleetRouter. */
  fleet: {
    setCaps(agent: Hex, caps: { maxPerSwap: bigint; maxPerDay: bigint }): Promise<unknown>;
    deactivate(agent: Hex): Promise<unknown>;
    swapExactIn(agentKey: Hex, zeroForOne: boolean, amountIn: bigint): Promise<Hex>;
  };
}

export function liveSepoliaLow(env: Record<string, string>): SepoliaLow {
  const cfg = loadFleetConfig() as ReturnType<typeof loadFleetConfig> & { poolManager: Hex };
  const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const fleet = createFleet({ rpcUrl: env.SEPOLIA_RPC_URL!, privateKey: env.SEPOLIA_ROOT_KEY as Hex });
  const usdIs0 = cfg.currency0.toLowerCase() === cfg.tUSD.toLowerCase();
  const signer = (key: Hex) => {
    const account = privateKeyToAccount(key, { nonceManager });
    return { account, wallet: createWalletClient({ account, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) }) };
  };
  const mined = async (h: Hex) => {
    const r = await pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error(`reverted ${h}`);
    return h;
  };
  return {
    async write(key, address, abi, functionName, args) {
      const { account, wallet } = signer(key);
      return mined(await withTxRetry(account.address, (o) => wallet.writeContract({ address, abi: abi as never, functionName, args, account, chain: sepolia, ...o } as never)));
    },
    read: <T>(address: Hex, abi: unknown, functionName: string, args: unknown[] = []) => pub.readContract({ address, abi: abi as never, functionName, args } as never) as Promise<T>,
    ethBalance: (address) => pub.getBalance({ address }),
    async sendEth(key, to, wei) {
      const { account, wallet } = signer(key);
      return mined(await withTxRetry(account.address, (o) => wallet.sendTransaction({ to, value: wei, account, chain: sepolia, ...o })));
    },
    poolDepth: async () => BigInt(Math.floor((await readUniswapPool(pub, cfg.poolManager, fleet.poolKey, usdIs0)).quote * 1e18)),
    fleet: {
      setCaps: (agent, caps) => fleet.setCaps(agent, caps),
      deactivate: (agent) => fleet.deactivate(agent),
      swapExactIn: (agentKey, zeroForOne, amountIn) => fleet.swapExactIn(agentKey, zeroForOne, amountIn),
    },
  };
}

/** Gas a new Sepolia agent of the legacy tree gets from the platform wallet (a user tree's comes from the user's root). */
const LEGACY_GAS_MIN = parseEther('0.0003');
const LEGACY_GAS_TOP_UP = parseEther('0.0005');

/**
 * Sepolia: Uniswap v4 spot through FleetRouter and FleetGuard. The root's own money moves (tUSD approvals to traders,
 * the address traders draw from and refund to) are signed by the root: the platform wallet (SEPOLIA_ROOT_KEY) by
 * default, or a user's own Sepolia root wallet (`root`, v3). FleetGuard registry writes stay with the platform wallet,
 * which owns the registry (`onlyOwner`).
 */
export function sepoliaIO(env: Record<string, string>, root?: { key: Hex }, low: SepoliaLow = liveSepoliaLow(env)): ChainIO {
  const cfg = loadFleetConfig() as ReturnType<typeof loadFleetConfig> & { oracle: Hex; board?: Hex };
  const board = cfg.board;
  const platformKey = env.SEPOLIA_ROOT_KEY as Hex;
  const rootKey = root?.key ?? platformKey;
  const rootAddress = privateKeyToAccount(rootKey).address;
  const usdIs0 = cfg.currency0.toLowerCase() === cfg.tUSD.toLowerCase();
  const read = <T>(address: Hex, abi: unknown, functionName: string, args: unknown[] = []) => low.read<T>(address, abi, functionName, args);
  const keyOf = (t: TraderRef) => `0x${t.key.replace(/^0x/, '')}` as Hex;
  const traderWrite = (t: TraderRef, address: Hex, abi: unknown, functionName: string, args: unknown[]) => low.write(keyOf(t), address, abi, functionName, args);
  return {
    now,
    oracle: async (a) => {
      if (a !== 'ETH') return { price1e8: 0n, updatedAt: 0n };
      const [p, at] = await read<[bigint, bigint]>(cfg.oracle, ORACLE, 'get', [assetId(a)]);
      return { price1e8: p, updatedAt: at };
    },
    nativeWei: async () => 0n,
    poolDepth: () => low.poolDepth(),
    usd: (addr) => read<bigint>(cfg.tUSD, ERC20, 'balanceOf', [addr]),
    eth: (addr) => read<bigint>(cfg.tETH, ERC20, 'balanceOf', [addr]),
    allowance: (addr) => read<bigint>(cfg.tUSD, ERC20, 'allowance', [rootAddress, addr]),
    perpEquity: async () => 0n,
    swapDailyLeft: async (addr) => {
      // FleetGuard's day number (block.timestamp / 1 days) and its running total of input amounts
      const day = BigInt(Math.floor(Date.now() / 1000 / 86400));
      const [, , maxPerDay] = await read<[boolean, bigint, bigint]>(cfg.registry, REGISTRY, 'agents', [addr]);
      const spent = await read<bigint>(cfg.hook, GUARD, 'spent', [addr, day]);
      return maxPerDay > spent ? maxPerDay - spent : 0n;
    },
    ...(board ? {
      boardTokens: { asset: cfg.tETH, usd: cfg.tUSD },
      boardOrders: async (limit: number) => {
        const next = await read<bigint>(board, BOARD, 'nextId');
        const out = [];
        for (let id = next - 1n; id >= 0n && out.length < limit; id--) {
          const [, sell, buyTok, remaining, price1e18, expiry, open] = await read<[Hex, Hex, Hex, bigint, bigint, bigint, boolean]>(board, BOARD, 'orders', [id]);
          out.push({ id, sell, buy: buyTok, remaining, price1e18, expiry, open });
        }
        return out;
      },
    } : {}),
    write: {
      ...(board ? {
        boardFill: async (t: TraderRef, id: bigint, buyWei: bigint) => {
          const a = await read<bigint>(cfg.tUSD, ERC20, 'allowance', [privateKeyToAccount(keyOf(t)).address, board]);
          if (a < buyWei) await traderWrite(t, cfg.tUSD, ERC20, 'approve', [board, 2n ** 255n]);
          return traderWrite(t, board, BOARD, 'fill', [id, buyWei]);
        },
      } : {}),
      approveTrader: (addr, amt) => low.write(rootKey, cfg.tUSD, ERC20, 'approve', [addr, amt]),
      draw: (t, amt) => traderWrite(t, cfg.tUSD, ERC20, 'transferFrom', [rootAddress, t.address, amt]),
      refund: (t, amt) => traderWrite(t, cfg.tUSD, ERC20, 'transfer', [rootAddress, amt]),
      spot: (t, side, usdWei, ethWei) =>
        side === 'buy' ? low.fleet.swapExactIn(keyOf(t), usdIs0, usdWei) : low.fleet.swapExactIn(keyOf(t), !usdIs0, ethWei),
      perpOpen: async () => { throw new Error('no perps on sepolia'); },
      perpClose: async () => { throw new Error('no perps on sepolia'); },
      async register(addr, perSwap, perDay) {
        await low.fleet.setCaps(addr, { maxPerSwap: perSwap, maxPerDay: perDay });
        // a user tree's trader gets its gas from the user's own Sepolia root at the epoch (sepoliaFuel), never here
        if (root) return;
        if ((await low.ethBalance(addr)) < LEGACY_GAS_MIN) await low.sendEth(platformKey, addr, LEGACY_GAS_TOP_UP);
      },
      deactivate: (addr) => low.fleet.deactivate(addr).then(() => undefined),
    },
  };
}
