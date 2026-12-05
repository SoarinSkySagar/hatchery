import { useEffect, useState } from 'react';
import { PageHead } from '../../components/bits';
import { API_URL, useData } from '../../data/live';
import { leafHash, verifyPath } from '../../lib/merkle';

interface Leaf { id: string; agent: string; kind: string; ts: number; txId: string | null }
interface Proof {
  leafId: string; epoch: number; entry: unknown; leaf: string; proof: string[]; root: string; sealed: boolean; sealedRoot: string | null; hcsTx: string | null;
}

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const time = (ts: number) => new Date(ts * 1000).toISOString().slice(11, 19);

export default function Proofs() {
  const { epochs, source, owner } = useData();
  const base = owner ? `${API_URL}/api/u/${encodeURIComponent(owner)}` : null;
  const [epoch, setEpoch] = useState<number | null>(null);
  const [leaves, setLeaves] = useState<Leaf[]>([]);
  const [leafId, setLeafId] = useState('');
  const [result, setResult] = useState<{ proof: Proof; ownHash: string; pathOk: boolean } | { error: string } | null>(null);

  useEffect(() => {
    if (epoch === null && epochs[0]) setEpoch(epochs[0].epoch);
  }, [epochs, epoch]);
  useEffect(() => {
    if (epoch === null || source !== 'live' || !base) return;
    fetch(`${base}/epochs/${epoch}/leaves`)
      .then((r) => (r.ok ? r.json() : []))
      .then((l: unknown) => setLeaves(Array.isArray(l) ? (l as Leaf[]) : []))
      .catch(() => setLeaves([]));
  }, [epoch, source, base]);

  async function check(id: string) {
    setLeafId(id);
    if (!base) return setResult({ error: 'Demo mode has no journal. Sign in, or open a user’s tree with ?u=<username>, to check real decisions.' });
    try {
      const r = await fetch(`${base}/proofs/${encodeURIComponent(id.trim())}`);
      if (!r.ok) return setResult({ error: ((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'not found' });
      const proof = (await r.json()) as Proof;
      // Done in this browser: re-hash the entry, then walk the path to the root
      const ownHash = leafHash(proof.entry);
      setResult({ proof, ownHash, pathOk: ownHash === proof.leaf && verifyPath(ownHash, proof.proof, proof.root) });
    } catch {
      setResult({ error: 'the engine API did not answer' });
    }
  }

  return (
    <>
      <PageHead title="Proofs" sub="Every decision of an epoch is a leaf of a Merkle tree. The root is written to Hedera and to the ENS name, so a decision can be checked without trusting this page." />

      <section className="panel" aria-labelledby="pf-epochs">
        <div className="panel__head"><h2 className="panel__title" id="pf-epochs">Epoch roots</h2></div>
        <div className="table-wrap">
          <table className="table table--hover">
            <thead><tr><th>Epoch</th><th>Decisions</th><th>Root</th><th>Status</th><th>On Hedera</th><th /></tr></thead>
            <tbody>
              {epochs.length === 0 && <tr><td colSpan={6} className="muted">No journal yet. Epochs are sealed on the platform’s schedule.</td></tr>}
              {epochs.map((e) => (
                <tr key={e.epoch}>
                  <td className="mono">{e.epoch}</td>
                  <td className="mono">{e.leaves}</td>
                  <td className="mono">{short(e.root)}</td>
                  <td><span className={`chip ${e.sealed ? 'chip--active' : 'chip--plain'}`}>{e.sealed ? 'Sealed' : 'Open'}</span></td>
                  <td>{e.hcsTx ? <a className="link-arrow" href={`https://hashscan.io/testnet/transaction/${e.hcsTx}`} target="_blank" rel="noreferrer">Seal message</a> : '–'}</td>
                  <td><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEpoch(e.epoch)} aria-pressed={epoch === e.epoch}>Show decisions</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid-2">
        <section className="panel" aria-labelledby="pf-leaves">
          <div className="panel__head"><h2 className="panel__title" id="pf-leaves">Decisions in epoch {epoch ?? '–'}</h2></div>
          <div className="table-wrap">
            <table className="table table--hover">
              <tbody>
                {leaves.length === 0 && <tr><td className="muted">Nothing recorded for this epoch.</td></tr>}
                {leaves.map((l) => (
                  <tr key={l.id}>
                    <td className="mono">{l.id}</td>
                    <td className="mono">{time(l.ts)}</td>
                    <td className="mono">{l.agent.split('.').slice(0, 2).join('.')}</td>
                    <td><span className="chip chip--plain">{l.kind}</span></td>
                    <td><button type="button" className="btn btn--ghost btn--sm" onClick={() => void check(l.id)}>Verify</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel" aria-labelledby="pf-check">
          <div className="panel__head"><h2 className="panel__title" id="pf-check">Check a decision</h2></div>
          <div className="panel__body detail-stack">
            <form className="proof-form" onSubmit={(e) => { e.preventDefault(); void check(leafId); }}>
              <label htmlFor="pf-id" className="mini">Leaf id</label>
              <div className="row-actions">
                <input id="pf-id" className="input input--mono" value={leafId} onChange={(e) => setLeafId(e.target.value)} placeholder="e3-12" />
                <button type="submit" className="btn btn--sm">Verify</button>
              </div>
            </form>
            {result && 'error' in result && <p className="note"><span className="note__dot" /> {result.error}</p>}
            {result && 'proof' in result && (
              <div className="detail-stack" aria-live="polite">
                <p className={`chip ${result.pathOk ? 'chip--active' : 'chip--bad'}`}>
                  {result.pathOk ? 'Verified in your browser: this decision is part of the root' : 'Does not verify'}
                </p>
                <dl className="kv">
                  <div><dt>Epoch</dt><dd className="mono">{result.proof.epoch} ({result.proof.sealed ? 'sealed' : 'still open: provisional root'})</dd></div>
                  <div><dt>Leaf</dt><dd className="mono">{short(result.ownHash)}</dd></div>
                  <div><dt>Root</dt><dd className="mono">{short(result.proof.root)}</dd></div>
                  <div><dt>Path</dt><dd className="mono">{result.proof.proof.length} hashes</dd></div>
                </dl>
                <pre className="code" tabIndex={0}><code>{JSON.stringify(result.proof.entry, null, 2)}</code></pre>
                {result.proof.hcsTx && <a className="link-arrow" href={`https://hashscan.io/testnet/transaction/${result.proof.hcsTx}`} target="_blank" rel="noreferrer">Root on HashScan</a>}
              </div>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
