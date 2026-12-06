import { Link } from 'react-router-dom';
import { PageHead, StatusChip, agentPath } from '../../components/bits';
import { useLastEpoch, useNow } from '../../components/LiveStatus';
import { DESK_AGENTS, gasOf, lowGas, lowGasText, useDesks, type Desk } from '../../data/desks';
import { useData, type DeskView, type TraderView } from '../../data/live';
import { useSession } from '../../data/session';
import type { Status } from '../../data/types';

const STATUSES: Status[] = ['active', 'paused', 'pruned', 'stopped'];

/** How often an epoch runs: it hands each network root's free tUSD to that network's traders. */
const EPOCH_MS = 30 * 60_000;

const fmt = (n: number, max = 2) => n.toLocaleString('en-US', { maximumFractionDigits: max });
const usd = (n: number | null) => (n === null ? '–' : `$${fmt(n)}`);

type DeskStatus = Desk['status'];
const STATUS_CHIP: Record<DeskStatus, { cls: string; text: string }> = {
  'not started': { cls: 'chip--plain', text: 'Not started' },
  starting: { cls: 'chip--paused', text: 'Starting…' },
  active: { cls: 'chip--active', text: 'Active' },
  paused: { cls: 'chip--paused', text: 'Paused' },
  failed: { cls: 'chip--stopped', text: 'Failed' },
};

const TEMPLATE_OF_VENUE: Record<string, Desk['template']> = { hedera: 'hbar-desk', sepolia: 'eth-desk' };

/** One desk of the page: its template entry (status, money) and, once started, its node in the snapshot (traders). */
interface Row {
  template: Desk['template'];
  title: string;
  network: string;
  venue: Desk['venue'];
  trades: string;
  status: DeskStatus;
  balances: NonNullable<Desk['funding']['balances']> | null;
  /** True when the desks list was read (balances may still be null: unreadable or no root yet). */
  listed: boolean;
  node: DeskView | null;
}

const nodeFor = (template: Desk['template'], venue: string, nodes: DeskView[]) =>
  nodes.find((d) => d.label === template) ?? nodes.find((d) => TEMPLATE_OF_VENUE[d.venue] === template && d.venue === venue) ?? null;

/** The desks list when it was read; else what the snapshot alone shows (started desks only, no balances). */
function rowsOf(desks: Desk[] | null, nodes: DeskView[]): Row[] {
  if (desks) {
    return desks.map((d) => ({
      template: d.template,
      title: d.title,
      network: d.network,
      venue: d.venue,
      trades: d.trades,
      status: d.status,
      balances: d.funding.balances,
      listed: true,
      node: d.status === 'not started' ? null : nodeFor(d.template, d.venue, nodes),
    }));
  }
  return nodes.map((n) => {
    const venue = n.venue === 'sepolia' ? 'sepolia' : 'hedera';
    return {
      template: TEMPLATE_OF_VENUE[venue],
      title: venue === 'hedera' ? 'HBAR desk' : 'ETH desk',
      network: venue === 'hedera' ? 'Hedera Testnet' : 'Ethereum Sepolia',
      venue,
      trades: `${n.asset} on ${venue === 'hedera' ? 'Hedera' : 'Sepolia'}`,
      status: n.status === 'paused' ? 'paused' : 'active',
      balances: null,
      listed: false,
      node: n,
    };
  });
}

/** "about 12 min", "any moment now" (never a past time), or null when the last epoch's time is unknown. */
function nextEpochText(lastAt: number | null | undefined, now: number): string | null {
  if (lastAt == null) return null;
  const left = lastAt + EPOCH_MS - now;
  if (left <= 60_000) return 'any moment now';
  return `about ${Math.ceil(left / 60_000)} min`;
}

const shortName = (name: string, rootName: string) => (name.endsWith(`.${rootName}`) ? name.slice(0, -rootName.length - 1) : name);

function positionText(t: TraderView) {
  if (t.position) return `${t.position.isLong ? 'Long' : 'Short'} ${usd(t.position.size)}`;
  if (t.orders > 0) return `${t.orders} order${t.orders > 1 ? 's' : ''} waiting`;
  return 'None';
}

function TradersTable({ row }: { row: Row }) {
  const { rootName } = useData();
  const id = `dk-${row.template}-traders`;
  const traders = row.node?.traders ?? [];
  if (traders.length === 0) {
    return (
      <div className="detail-stack">
        <h3 className="fund__sub" id={id}>
          Traders
        </h3>
        <p className="muted">
          {row.status === 'not started'
            ? `Once started, this desk runs ${DESK_AGENTS[row.template].join(', ')}. Its traders show here with their status, reputation, the tUSD allocated to each, their current value, how much they may risk and any open position or orders.`
            : row.status === 'starting'
              ? 'The desk is being set up. Its traders show here when it is done.'
              : 'No traders listed for this desk yet. They show here with the next snapshot.'}
        </p>
      </div>
    );
  }
  return (
    <div className="detail-stack">
      <h3 className="fund__sub" id={id}>
        Traders
      </h3>
      <div className="table-wrap">
        <table className="table table--hover" aria-labelledby={id}>
          <thead>
            <tr>
              <th>Trader</th>
              <th>Status</th>
              <th className="num">Reputation</th>
              <th className="num">Allocated</th>
              <th className="num">Value now</th>
              <th className="num">May risk</th>
              <th>Position or orders</th>
            </tr>
          </thead>
          <tbody>
            {traders.map((t) => (
              <tr key={t.name}>
                <td>
                  <Link to={agentPath(t.name, rootName)} className="mono">
                    {shortName(t.name, rootName)}
                  </Link>
                  <span className="cell-sub">{t.instrument || 'trader'}</span>
                </td>
                <td>
                  <StatusChip status={(STATUSES.includes(t.status as Status) ? t.status : 'stopped') as Status} />
                </td>
                <td className="num mono">{t.rep.toFixed(2)}</td>
                <td className="num mono">{fmt(t.limit)} tUSD</td>
                <td className="num mono">{usd(t.value)}</td>
                <td className="num mono">{usd(t.exposure)}</td>
                <td>{positionText(t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DeskSection({ row, owner, lastAt, now }: { row: Row; owner: boolean; lastAt: number | null; now: number }) {
  const titleId = `dk-${row.template}`;
  const chip = STATUS_CHIP[row.status];
  const gas = gasOf(row);
  const b = row.balances;
  const next = nextEpochText(lastAt, now);
  // An ETH desk whose root keeps free tUSD while nothing was handed out, although an epoch ran: its traders could not
  // get the money (gas or the Uniswap guard registration is missing)
  const epochPassed = lastAt != null;
  const stuck = row.venue === 'sepolia' && (row.status === 'active' || row.status === 'paused') && !!b && b.tusdFree > 0 && b.tusdAllocated === 0 && epochPassed;
  const control =
    row.status === 'not started' ? 'Start it' : row.status === 'active' ? 'Pause it' : row.status === 'paused' ? 'Resume it' : row.status === 'failed' ? 'Retry the start' : null;

  return (
    <section className="panel" aria-labelledby={titleId}>
      <div className="panel__head">
        <h2 className="panel__title" id={titleId}>
          {row.title}
        </h2>
        <span className={`chip ${chip.cls}`}>{chip.text}</span>
      </div>
      <div className="panel__body detail-stack">
        <dl className="kv dk__facts">
          <div>
            <dt>Network</dt>
            <dd>{row.network}</dd>
          </div>
          <div>
            <dt>Trades</dt>
            <dd>{row.node ? `${row.node.asset} · ` : ''}{row.trades}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              {chip.text}
              {owner && control && (
                <>
                  {' · '}
                  <Link to={`/app#desk-${row.template}`}>{control} on the Overview</Link>
                </>
              )}
            </dd>
          </div>
        </dl>

        <div className="dk__money detail-stack" role="group" aria-labelledby={`${titleId}-money`}>
          <h3 className="fund__sub" id={`${titleId}-money`}>
            Money on {row.network}
          </h3>
          {b ? (
            <dl className="kv dk__kv">
              <div>
                <dt>Free tUSD</dt>
                <dd className="mono">{fmt(b.tusdFree)}</dd>
                <dd className="cell-sub">In the root, waiting</dd>
              </div>
              <div>
                <dt>Allocated tUSD</dt>
                <dd className="mono">{fmt(b.tusdAllocated)}</dd>
                <dd className="cell-sub">Handed to the traders</dd>
              </div>
              <div>
                <dt>{gas} for gas</dt>
                <dd className="mono">{fmt(b.gas, row.venue === 'hedera' ? 4 : 6)}</dd>
                <dd className="cell-sub">Pays the agents’ fees</dd>
              </div>
            </dl>
          ) : (
            <p className="muted">
              {!row.listed
                ? 'Balances could not be read just now.'
                : row.venue === 'sepolia' && row.status === 'not started'
                  ? 'Starting the ETH desk creates your Sepolia root wallet; its balances show here.'
                  : 'Balances could not be read just now.'}
            </p>
          )}
          <p>
            Free tUSD moves to the traders at the next epoch (every 30 minutes), split by reputation.{' '}
            <strong>Next epoch: {next ?? 'unknown'}.</strong>
          </p>
          <p className="field__hint">The balances belong to the {row.network} root, so every desk on that network shares them.</p>
          {b && lowGas(row, b.gas) ? (
            <p className="signin__msg signin__msg--bad" role="alert">
              {lowGasText(row, b.gas).replace('below', 'on the Overview')}
            </p>
          ) : stuck && (
            <p className="signin__msg signin__msg--bad" role="note">
              The ETH desk needs Sepolia ETH in its root to pay its traders’ gas, and the platform’s Sepolia wallet must have ETH to register the traders on the Uniswap guard. Until both have ETH, the
              free tUSD stays in the root.
            </p>
          )}
        </div>

        <TradersTable row={row} />
      </div>
    </section>
  );
}

/**
 * Desks: one section per desk template of the viewed tree (started or not), with its network, what it trades, its
 * status, its money (free in the root, allocated to traders, gas) and when the next epoch moves free tUSD, then its
 * traders. Starting, pausing and funding stay on the Overview's Desks panel.
 */
export default function Desks() {
  const { mode, owner, desks: nodes } = useData();
  const { session } = useSession();
  const own = mode === 'own' && session?.username === owner && session.status === 'ready';
  const { desks, readError } = useDesks(owner, own);
  const last = useLastEpoch();
  const now = useNow(15_000);
  const rows = rowsOf(desks, nodes);

  return (
    <>
      <PageHead title="Desks" sub="Each desk, its money and its traders. Deposits wait in the root as free tUSD until the next epoch hands them to the traders." />
      {!desks && readError && <p className="field__hint field__hint--bad">{readError}{nodes.length ? ' Showing the started desks from the tree.' : ''}</p>}
      {desks && readError && <p className="field__hint field__hint--bad">{readError} Showing the last state read.</p>}
      {!desks && !readError && (
        <p className="muted" role="status">
          Reading the desks…
        </p>
      )}
      {rows.map((r) => (
        <DeskSection key={r.template} row={r} owner={own} lastAt={last?.at ?? null} now={now} />
      ))}
    </>
  );
}
