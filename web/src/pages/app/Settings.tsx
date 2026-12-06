import { PageHead, ScheduleNote } from '../../components/bits';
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

export default TreeSettings;
