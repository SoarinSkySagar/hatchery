import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import AgentTree from '../../components/AgentTree';
import { PageHead } from '../../components/bits';
import { useData } from '../../data/live';

/**
 * The tree as it is right now: only agents that exist and run (active), plus a paused desk's agents, marked paused.
 * Retired, pruned and stopped agents (and finished task nodes) are not drawn. Redrawn on every snapshot (10 s).
 */
export default function Tree() {
  const { agents, teams, rootName, source, desks, mode } = useData();
  const now = useMemo(() => agents.filter((a) => a.status === 'active' || a.status === 'paused'), [agents]);
  const active = now.filter((a) => a.status === 'active').length;
  const paused = now.length - active;
  return (
    <>
      <PageHead
        title="Agent tree"
        sub={`${active} agents running under ${rootName}${paused ? `, ${paused} paused` : ''}. This is the tree right now: it updates every 10 seconds, and agents that were retired or pruned are not shown.`}
      />
      {desks.length === 0 && (
        <p className="note">
          <span className="note__dot" />
          {mode === 'own' ? (
            <span>
              No desk yet, so only your root and its elder are here. <Link to="/app">Start a desk</Link> and its agents appear within a minute.
            </span>
          ) : (
            <span>This tree has no desk yet.</span>
          )}
        </p>
      )}
      <AgentTree agents={now} teams={teams} rootName={rootName} live={source === 'live'} />
      <section className="panel tree__key" aria-label="How to read the tree">
        <div className="panel__body">
          <ul className="tree__legend">
            <li><span className="tree__swatch tree__swatch--pipe" /> Line: parent to child. Control, money and briefs flow down.</li>
            <li><span className="tree__swatch tree__swatch--active" /> Solid ring: running now.</li>
            <li><span className="tree__swatch tree__swatch--paused" /> Dashed ring, “paused” under the name: its desk is paused (no research, no trading).</li>
            <li><span className="tree__glyph" aria-hidden="true">■</span> Desk · <span className="tree__glyph" aria-hidden="true">▲</span> intel or researcher · <span className="tree__glyph tree__glyph--tag" aria-hidden="true">◆</span> trader · <span className="tree__glyph" aria-hidden="true">●</span> root, elder, utilities</li>
          </ul>
        </div>
      </section>
    </>
  );
}
