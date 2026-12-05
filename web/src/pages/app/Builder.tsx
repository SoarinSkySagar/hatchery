import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Arrow from '../../components/Arrow';
import { PageHead } from '../../components/bits';
import { BLOCKS } from '../../data/rules';
import { TEAMS } from '../../data/demo';
import { BLANK_DRAFT, draftFromTeam, draftToYaml, slug } from '../../data/stack';
import type { StackDraft } from '../../data/stack';
import { useData } from '../../data/live';

const TEMPLATES = TEAMS.filter((t) => ['loan-guardian', 'news-desk', 'eth-desk'].includes(t.label));

export default function Builder() {
  const [params] = useSearchParams();
  const { rootName, mode } = useData();
  const initial = TEMPLATES.find((t) => t.label === params.get('template'));
  const [d, setD] = useState<StackDraft>(initial ? draftFromTeam(initial) : BLANK_DRAFT);
  const set = <K extends keyof StackDraft>(k: K, v: StackDraft[K]) => setD((p) => ({ ...p, [k]: v }));
  const unit = d.venue === 'hedera' ? 'HBAR' : 'tUSD';
  const labelOk = /^[a-z0-9-]{1,32}$/.test(d.team);
  const traderOptions = BLOCKS.trader.filter((b) => (d.venue === 'sepolia' ? b.id === 'uniswap-swap' : b.id !== 'uniswap-swap'));
  const target = `/app/teams/${slug(d.team)}`;

  return (
    <>
      <PageHead
        title="Builder"
        sub="Choose a data source, a trading action, a venue and a limit. The stack on the right is what gets stored in the team’s ENS record."
      >
        <button type="button" className="btn btn--ghost btn--sm">
          Save as template
        </button>
      </PageHead>
      {mode !== 'demo' && (
        <p className="note">
          <span className="note__dot" /> Adding teams to a tree from the dashboard is not part of this version yet: the builder drafts a stack only.
        </p>
      )}

      <div className="tplbar" role="group" aria-label="Start from a template">
        <span className="tplbar__label">Start from</span>
        {TEMPLATES.map((t) => (
          <Link
            key={t.label}
            to={`/app/builder?template=${t.label}`}
            onClick={() => setD(draftFromTeam(t))}
            className={`seg__btn tplbar__btn ${params.get('template') === t.label ? 'is-on' : ''}`}
          >
            {t.label}
          </Link>
        ))}
        <Link to="/app/builder" onClick={() => setD(BLANK_DRAFT)} className="seg__btn tplbar__btn">
          Blank
        </Link>
      </div>

      <div className="builder">
        <form className="builder__form panel" onSubmit={(e) => e.preventDefault()}>
          <div className="panel__body form-grid">
            <div className="field">
              <label className="field__label" htmlFor="b-team">
                Team label
              </label>
              <input id="b-team" className="input input--mono" value={d.team} onChange={(e) => set('team', e.target.value)} aria-invalid={!labelOk} aria-describedby="b-team-hint" />
              <span id="b-team-hint" className={`field__hint ${labelOk ? '' : 'field__hint--bad'}`}>
                {labelOk ? `Becomes ${d.team}.${rootName}` : 'Lowercase letters, digits and hyphens, up to 32 characters.'}
              </span>
            </div>

            <div className="field">
              <span className="field__label" id="b-venue-l">
                Venue
              </span>
              <div className="seg" role="group" aria-labelledby="b-venue-l">
                <button type="button" className="seg__btn" aria-pressed={d.venue === 'hedera'} onClick={() => setD((p) => ({ ...p, venue: 'hedera', traderBlock: 'saucerswap-swap' }))}>
                  Hedera testnet
                </button>
                <button type="button" className="seg__btn" aria-pressed={d.venue === 'sepolia'} onClick={() => setD((p) => ({ ...p, venue: 'sepolia', traderBlock: 'uniswap-swap' }))}>
                  Sepolia (Uniswap)
                </button>
              </div>
              <span className="field__hint">Sepolia teams trade through the FleetGuard hook.</span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="b-util">
                Utility agent: data source
              </label>
              <select id="b-util" className="select" value={d.utilityBlock} onChange={(e) => set('utilityBlock', e.target.value)}>
                {BLOCKS.utility.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
              <span className="field__hint">{BLOCKS.utility.find((b) => b.id === d.utilityBlock)?.hint}</span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="b-every">
                Check every
              </label>
              <input id="b-every" className="input input--mono" value={d.every} onChange={(e) => set('every', e.target.value)} />
              <span className="field__hint">For example 30s, 5m, 1h.</span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="b-trader">
                Trading agent: action
              </label>
              <select id="b-trader" className="select" value={d.traderBlock} onChange={(e) => set('traderBlock', e.target.value)}>
                {traderOptions.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
              <span className="field__hint">{BLOCKS.trader.find((b) => b.id === d.traderBlock)?.hint} Trading code is never user-supplied.</span>
            </div>

            <div className="field">
              <span className="field__label" id="b-score-l">
                Score by
              </span>
              <div className="seg" role="group" aria-labelledby="b-score-l">
                <button type="button" className="seg__btn" aria-pressed={d.score === 'pnl'} onClick={() => set('score', 'pnl')}>
                  Profit and loss
                </button>
                <button type="button" className="seg__btn" aria-pressed={d.score === 'health'} onClick={() => set('score', 'health')}>
                  Position health
                </button>
              </div>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="b-limit">
                Spending limit ({unit})
              </label>
              <input id="b-limit" type="number" min={0} className="input input--mono" value={d.limit} onChange={(e) => set('limit', Number(e.target.value))} />
              <span className="field__hint">{d.venue === 'hedera' ? 'Enforced by a Hedera allowance.' : 'Daily cap enforced by the FleetGuard hook.'}</span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="b-max">
                Per-trade cap ({unit})
              </label>
              <input id="b-max" type="number" min={0} className="input input--mono" value={d.maxTrade} onChange={(e) => set('maxTrade', Number(e.target.value))} />
              <span className="field__hint">Must not exceed the spending limit.</span>
            </div>

            <div className="field field--wide">
              <label className="field__label" htmlFor="b-prompt">
                Strategy prompt
              </label>
              <textarea id="b-prompt" className="textarea" value={d.prompt} onChange={(e) => set('prompt', e.target.value)} />
              <span className="field__hint">The trader sees this and the team lead’s brief. It never sees raw web content.</span>
            </div>
          </div>
        </form>

        <aside className="builder__side">
          <div>
            <div className="code__bar">
              <span>stack.yaml</span>
              <span>preview</span>
            </div>
            <pre className="code" tabIndex={0}>
              <code>{draftToYaml({ ...d, team: slug(d.team) })}</code>
            </pre>
          </div>
          <div className="builder__go">
            <Link to={target} className="btn">
              Spawn team <Arrow />
            </Link>
            <button type="button" className="btn btn--ghost">
              Validate stack
            </button>
          </div>
          <p className="muted builder__note">
            Spawning creates three ENS names, three Hedera accounts, the team’s topics and a {unit} allowance.
          </p>
        </aside>
      </div>
    </>
  );
}
