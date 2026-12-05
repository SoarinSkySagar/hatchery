import { MIRROR, sleep, withRetry } from './client';
import { AccountCreateTransaction, Client, Hbar, KeyList, PrivateKey, TransferTransaction } from '@hashgraph/sdk';

export interface ChildAccount {
  accountId: string;
  key: PrivateKey;
  evmAddress: `0x${string}`;
}

/**
 * Child account: ECDSA key, controlled by threshold 1 of [childKey, parentKey] so the parent can always act for it.
 * `client` pays the creation fee and funds `initialHbar`.
 */
export async function createChildAccount(client: Client, parentKey: PrivateKey, initialHbar: number): Promise<ChildAccount> {
  const key = PrivateKey.generateECDSA();
  const control = new KeyList([key.publicKey, parentKey.publicKey], 1);
  const res = await new AccountCreateTransaction()
    .setKeyWithoutAlias(control)
    .setInitialBalance(new Hbar(initialHbar))
    .setMaxAutomaticTokenAssociations(10)
    .execute(client);
  const receipt = await res.getReceipt(client);
  const accountId = receipt.accountId!.toString();
  const evmAddress = `0x${key.publicKey.toEvmAddress()}` as `0x${string}`;
  return { accountId, key, evmAddress };
}

/**
 * HBAR balance in tinybars from the mirror node. Consensus-node balance queries return BUSY often on testnet.
 * Waits until two reads agree so a just-finished transaction is reflected.
 */
export async function balanceTinybars(accountId: string): Promise<bigint> {
  const read = async () => {
    const r = await fetch(`${MIRROR}/balances?account.id=${accountId}`);
    if (!r.ok) throw new Error(`mirror ${r.status}`);
    const j = (await r.json()) as { balances: { balance: number }[] };
    return BigInt(j.balances[0]?.balance ?? 0);
  };
  let prev = await read();
  for (let i = 0; i < 10; i++) {
    await sleep(3000);
    const cur = await read();
    if (cur === prev) return cur;
    prev = cur;
  }
  return prev;
}

export async function hbarBalance(accountId: string): Promise<number> {
  return Number(await balanceTinybars(accountId)) / 1e8;
}

/** Move a child's whole HBAR balance to `to`. The signer is the parent key; `client` pays the fee. */
export async function sweepHbar(client: Client, child: string, parentKey: PrivateKey, to: string): Promise<string> {
  const tiny = await balanceTinybars(child);
  if (tiny <= 0n) return 'nothing-to-sweep';
  const amount = Hbar.fromTinybars(tiny.toString());
  return withRetry(async () => {
    const tx = await new TransferTransaction()
      .addHbarTransfer(child, amount.negated())
      .addHbarTransfer(to, amount)
      .freezeWith(client)
      .sign(parentKey);
    const res = await tx.execute(client);
    await res.getReceipt(client);
    return res.transactionId.toString();
  });
}

/** Keep a trader account able to pay contract-call fees: if it holds under `min` HBAR, the root sends it up to `target`. */
export async function topUpHbar(client: Client, account: string, min: number, target: number): Promise<number> {
  const r = await fetch(`${MIRROR}/balances?account.id=${account}`);
  const have = r.ok ? Number(((await r.json()) as { balances: { balance: number }[] }).balances[0]?.balance ?? 0) / 1e8 : min;
  if (have >= min) return 0;
  const add = Math.ceil((target - have) * 1e8) / 1e8;
  await withRetry(async () => {
    const res = await new TransferTransaction().addHbarTransfer(client.operatorAccountId!, new Hbar(-add)).addHbarTransfer(account, new Hbar(add)).execute(client);
    await res.getReceipt(client);
  });
  return add;
}
