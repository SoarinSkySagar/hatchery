import { PageHead, ScheduleNote } from '../../components/bits';
import { ACCOUNT_PLACEHOLDER } from '../../data/demo';
import { useData } from '../../data/live';
import { PLATFORM_NAME } from '../../data/username';

/** A user's tree: what it is, read only. v3 has no settings to change from the dashboard. */
function TreeSettings() {
  const { rootName, owner, findAgent, mode } = useData();
  const rootAccount = findAgent(rootName)?.hederaAccountId;
  return (
    <>
      <PageHead title="Settings" sub={mode === 'own' ? 'Your root agent and where it lives.' : `The root agent of ${owner}’s tree.`} />
      <ScheduleNote />
      <div className="settings">
        <section className="panel" aria-labelledby="st-root">
          <div className="panel__head">
            <h2 className="panel__title" id="st-root">
              Root identity
            </h2>
          </div>
          <div className="panel__body form-grid">
            <div className="field">
              <label className="field__label" htmlFor="s-ens">
                Root agent (ENS on Sepolia)
              </label>
              <input id="s-ens" className="input input--mono" value={rootName} readOnly />
              <span className="field__hint">{PLATFORM_NAME} is the platform’s name, not an agent. This tree’s root is {rootName}.</span>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="s-hedera">
                Root Hedera account
              </label>
              <input id="s-hedera" className="input input--mono" value={rootAccount ?? 'Not in the snapshot yet'} readOnly />
              <span className="field__hint">Owns the tree’s topics and holds its test capital.</span>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

export default function Settings() {
  const { mode } = useData();
  return mode === 'demo' ? <DemoSettings /> : <TreeSettings />;
}

function DemoSettings() {
  const { rootName: ROOT_NAME, budget: BUDGET, findAgent } = useData();
  const rootAccount = findAgent(ROOT_NAME)?.hederaAccountId ?? ACCOUNT_PLACEHOLDER;
  return (
    <>
      <PageHead title="Settings" sub="Your root name, the budget rules the epoch uses, and API keys.">
        <button type="button" className="btn btn--sm">
          Save changes
        </button>
      </PageHead>

      <div className="settings">
        <section className="panel" aria-labelledby="st-root">
          <div className="panel__head">
            <h2 className="panel__title" id="st-root">
              Root identity
            </h2>
          </div>
          <div className="panel__body form-grid">
            <div className="field">
              <label className="field__label" htmlFor="s-ens">
                Root agent (ENS on Sepolia)
              </label>
              <input id="s-ens" key={ROOT_NAME} className="input input--mono" defaultValue={ROOT_NAME} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="s-hedera">
                Hedera operator account
              </label>
              <input id="s-hedera" key={rootAccount} className="input input--mono" defaultValue={rootAccount} />
              <span className="field__hint">Pays fees for every agent. Agents only sign.</span>
            </div>
          </div>
        </section>

        <section className="panel" aria-labelledby="st-budget">
          <div className="panel__head">
            <h2 className="panel__title" id="st-budget">
              Budget rules
            </h2>
          </div>
          <div className="panel__body form-grid">
            <div className="field">
              <label className="field__label" htmlFor="s-total">
                Total budget (HBAR)
              </label>
              <input id="s-total" key={BUDGET.total} type="number" className="input input--mono" defaultValue={BUDGET.total} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="s-floor">
                Floor per team (HBAR)
              </label>
              <input id="s-floor" type="number" className="input input--mono" defaultValue={50} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="s-cull">
                Cull line (fitness)
              </label>
              <input id="s-cull" type="number" step="0.05" className="input input--mono" defaultValue={-0.3} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="s-max">
                Maximum teams
              </label>
              <input id="s-max" type="number" className="input input--mono" defaultValue={4} />
            </div>
          </div>
        </section>

        <section className="panel" aria-labelledby="st-keys">
          <div className="panel__head">
            <h2 className="panel__title" id="st-keys">
              API keys
            </h2>
            <button type="button" className="btn btn--ghost btn--sm">
              Create key
            </button>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Key</th>
                  <th>Created</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>demo-key</td>
                  <td className="mono">hk_test_················</td>
                  <td>Synthetic</td>
                  <td>
                    <button type="button" className="btn btn--danger btn--sm">
                      Revoke
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel panel--danger" aria-labelledby="st-danger">
          <div className="panel__head">
            <h2 className="panel__title" id="st-danger">
              Danger zone
            </h2>
          </div>
          <div className="panel__body danger">
            <p>Pause every team at once. Allowances go to zero and the registry marks every agent inactive.</p>
            <button type="button" className="btn btn--danger">
              Pause all teams
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
