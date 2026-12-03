import { MIRROR } from './client';

export async function readMessages(topicId: string, afterSeq = 0): Promise<{ seq: number; json: unknown; ts: string }[]> {
  const out: { seq: number; json: unknown; ts: string }[] = [];
  const seq = afterSeq > 0 ? `sequencenumber=gt:${afterSeq}&` : ''; // the mirror rejects gt:0
  let url: string | null = `${MIRROR}/topics/${topicId}/messages?${seq}limit=100&order=asc`;
  while (url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`mirror ${r.status}`);
    const j = (await r.json()) as { messages: { sequence_number: number; message: string; consensus_timestamp: string }[]; links?: { next?: string | null } };
    for (const m of j.messages) {
      let json: unknown;
      try {
        json = JSON.parse(Buffer.from(m.message, 'base64').toString('utf8'));
      } catch {
        json = null; // not JSON: surfaced as null, callers treat as invalid
      }
      out.push({ seq: m.sequence_number, json, ts: m.consensus_timestamp });
    }
    url = j.links?.next ? `https://testnet.mirrornode.hedera.com${j.links.next}` : null;
  }
  return out;
}

export async function tokenBalances(accountId: string): Promise<{ tokenId: string; balance: number }[]> {
  const r = await fetch(`${MIRROR}/accounts/${accountId}/tokens?limit=100`);
  if (!r.ok) throw new Error(`mirror ${r.status}`);
  const j = (await r.json()) as { tokens: { token_id: string; balance: number }[] };
  return j.tokens.map((t) => ({ tokenId: t.token_id, balance: t.balance }));
}

/** Newest-first messages of a topic (for dashboards). */
export async function readRecent(topicId: string, limit = 25): Promise<{ seq: number; json: unknown; ts: string }[]> {
  const r = await fetch(`${MIRROR}/topics/${topicId}/messages?limit=${limit}&order=desc`);
  if (!r.ok) throw new Error(`mirror ${r.status}`);
  const j = (await r.json()) as { messages: { sequence_number: number; message: string; consensus_timestamp: string }[] };
  return j.messages.map((m) => {
    let json: unknown = null;
    try { json = JSON.parse(Buffer.from(m.message, 'base64').toString('utf8')); } catch { /* leave null */ }
    return { seq: m.sequence_number, json, ts: m.consensus_timestamp };
  });
}
