import AgentTree from '../../components/AgentTree';
import { PageHead } from '../../components/bits';
import { useData } from '../../data/live';

export default function Tree() {
  const { agents, teams, rootName, source } = useData();
  const live = agents.filter((a) => a.status !== 'pruned').length;
  return (
    <>
      <PageHead title="Agent tree" sub={`${live} agents under ${rootName}. Parents control children; children never control parents.`} />
      <AgentTree agents={agents} teams={teams} rootName={rootName} live={source === 'live'} />
      <section className="panel tree__key" aria-label="How to read the tree">
        <div className="panel__body">
          <ul className="tree__legend">
            <li><span className="tree__swatch tree__swatch--pipe" /> Solid line: parent to child. Control, budget and commands flow down.</li>
            <li><span className="tree__swatch tree__swatch--bred" /> Dashed arc: a team bred from another, with a mutated genome.</li>
            <li><span className="tree__swatch tree__swatch--paused" /> Dashed ring: paused. Faded: pruned.</li>
          </ul>
        </div>
      </section>
    </>
  );
}
