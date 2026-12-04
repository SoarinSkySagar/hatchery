import { PageHead, StatusChip } from '../../components/bits';
import { useData } from '../../data/live';

const usd = (n: number | null, d = 2) => (n === null ? '–' : `$${n.toFixed(d)}`);

export default function Risk() {
  const { risk, desks, source } = useData();
  const pct = Math.round(risk.rho * 100);
  return (
    <>
      <PageHead
        title="Risk"
        sub="Every trader risks a share of its cushion above a floor. A stop-out closes the trader and cuts the whole tree’s risk factor; clean epochs restore it."
      />

      <section className="panel risk-rho" aria-labelledby="rk-rho">
        <div className="panel__head">
          <h2 className="panel__title" id="rk-rho">Tree risk factor</h2>
          <span className="mono risk-rho__val">ρ = {risk.rho.toFixed(3)}</span>
        </div>
        <div className="panel__body">
          <div className="bar" role="img" aria-label={`Risk factor ${pct} percent`}>
            <span className={`bar__fill ${risk.rho < 0.7 ? 'bar__fill--tag' : ''}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="muted">
            Each stop-loss multiplies ρ by 0.8. Each epoch without one adds 5 %, up to 1. Every trader’s exposure is multiplied by ρ.
            {risk.cleanEpochs > 0 && ` Clean epochs in a row: ${risk.cleanEpochs}.`}
          </p>
        </div>
      </section>

      {desks.length === 0 && (
        <p className="muted">{source === 'live' ? 'No desks yet. Spawn one to see its traders here.' : 'Desks appear here once the engine is connected.'}</p>
      )}

      {desks.map((d) => (
        <section key={d.name} className="panel" aria-labelledby={`rk-${d.label}`}>
          <div className="panel__head">
            <h2 className="panel__title" id={`rk-${d.label}`}>{d.label}</h2>
            <span className="chips">
              <span className="chip chip--plain">{d.venue === 'sepolia' ? 'Sepolia' : 'Hedera'}</span>
              <span className="chip chip--plain">{d.asset} {d.price === null ? '–' : `$${d.price.toPrecision(4)}`}{d.stale ? ' (stale)' : ''}</span>
              <span className="chip chip--plain">Capital {usd(d.capital, 0)}</span>
              <span className="chip chip--plain">Reputation {d.rep.toFixed(2)}</span>
            </span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Trader</th><th>Status</th><th className="num">Rep</th><th className="num">Baseline</th><th className="num">Floor</th>
                  <th className="num">Value</th><th className="num">May risk</th><th>Position</th>
                </tr>
              </thead>
              <tbody>
                {d.traders.map((t) => (
                  <tr key={t.name}>
                    <td className="mono">{t.instrument}</td>
                    <td><StatusChip status={t.status as 'active'} /></td>
                    <td className="num">{t.rep.toFixed(2)}</td>
                    <td className="num mono">{usd(t.V0)}</td>
                    <td className="num mono">{usd(t.floor)}</td>
                    <td className="num mono">{usd(t.value)}</td>
                    <td className="num mono">{usd(t.exposure)}</td>
                    <td className="mono">
                      {t.position ? `${t.position.isLong ? 'long' : 'short'} ${usd(t.position.size)}` : t.orders > 0 ? `${t.orders} order${t.orders > 1 ? 's' : ''} waiting` : '–'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="panel__body">
            <p className="muted">
              Stop-loss at {(d.traders[0]?.stopLoss ?? 0) * 100}% below the baseline{d.traders[0]?.takeProfit ? `, take-profit at +${d.traders[0].takeProfit * 100}%` : ', no take-profit'}.
              Spot and buyer traders are capped at 1× on-chain; only the perps trader may use leverage (max 3×).
            </p>
          </div>
        </section>
      ))}
    </>
  );
}
