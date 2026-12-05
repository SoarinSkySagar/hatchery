import { AccountAllowanceApproveTransaction, Client, Hbar, PrivateKey, TransferTransaction } from '@hashgraph/sdk';
import { clientFor, MIRROR } from './client';

/** Owner grants `spender` an HBAR allowance. Setting it again replaces the amount; 0 revokes. */
export async function setHbarAllowance(client: Client, owner: string, ownerKey: PrivateKey, spender: string, hbar: number): Promise<string> {
  const tx = await new AccountAllowanceApproveTransaction()
    .approveHbarAllowance(owner, spender, new Hbar(hbar))
    .freezeWith(client)
    .sign(ownerKey);
  const res = await tx.execute(client);
  await res.getReceipt(client);
  return res.transactionId.toString();
}

/**
 * Spender draws `hbar` from `owner` through the allowance. The transaction ID comes from the spender,
 * who pays the fee, so the spender needs a little HBAR of its own. Hedera rejects draws above the allowance.
 */
export async function drawHbar(owner: string, spender: string, spenderKey: PrivateKey, hbar: number): Promise<string> {
  const client = clientFor(spender, spenderKey);
  try {
    const res = await new TransferTransaction()
      .addApprovedHbarTransfer(owner, new Hbar(-hbar))
      .addHbarTransfer(spender, new Hbar(hbar))
      .execute(client);
    await res.getReceipt(client);
    return res.transactionId.toString();
  } finally {
    client.close();
  }
}

/** Remaining HBAR the spender may still draw from owner, from the mirror node. */
export async function remainingAllowance(owner: string, spender: string): Promise<number> {
  const r = await fetch(`${MIRROR}/accounts/${owner}/allowances/crypto?spender.id=${spender}`);
  if (!r.ok) throw new Error(`mirror ${r.status}`);
  const j = (await r.json()) as { allowances: { amount: number }[] };
  const tiny = j.allowances[0]?.amount ?? 0;
  return tiny / 1e8; // tinybars -> HBAR
}

/**
 * Pay `hbar` from `owner` to `payTo` through the owner's allowance to `spender`, with a memo (the invoice nonce).
 * The spender signs and pays the fee, so a spender can never spend more than its allowance.
 */
export async function payApproved(owner: string, spender: string, spenderKey: PrivateKey, payTo: string, tinybars: number, memo: string): Promise<string> {
  const client = clientFor(spender, spenderKey);
  try {
    const res = await new TransferTransaction()
      .addApprovedHbarTransfer(owner, Hbar.fromTinybars(-tinybars))
      .addHbarTransfer(payTo, Hbar.fromTinybars(tinybars))
      .setTransactionMemo(memo)
      .execute(client);
    await res.getReceipt(client);
    return res.transactionId.toString();
  } finally {
    client.close();
  }
}
