import { TEAMS } from '../data/demo';
import type { Team } from '../data/demo';

const THRESHOLD = -0.3;

/** Fitness board: each team's score on a −1…+1 axis with the cull line marked. */
export default function EpochBoard({ teams = TEAMS }: { teams?: Team[] }) {
  const rows = [...teams].sort((a, b) => b.fitness - a.fitness);
  const pos = (v: number) => `${((v + 1) / 2) * 100}%`;
  return (
    <div className="board" role="img" aria-label="Fitness scores per team from minus one to plus one with the cull line at minus 0.3. Synthetic data.">
      <div className="board__axis" aria-hidden="true">
        <span>−1</span>
        <span>0</span>
        <span>+1</span>
      </div>
      <ul className="board__rows">
        {rows.map((t) => {
          const left = Math.min(0.5, (t.fitness + 1) / 2);
          const width = Math.abs(t.fitness) / 2;
          const culled = t.status === 'pruned';
          return (
            <li key={t.label} className="board__row">
              <span className="board__name mono">{t.label}</span>
              <span className="board__track">
                <span className="board__zero" />
                <span className="board__cull" style={{ left: pos(THRESHOLD) }} />
                <span
                  className="board__fill"
                  data-neg={t.fitness < 0}
                  data-culled={culled}
                  style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
                />
              </span>
              <span className="board__val mono">{t.fitness > 0 ? '+' : ''}{t.fitness.toFixed(2)}</span>
              <span className="board__verdict">
                {culled ? 'Culled' : t.fitness >= 0.7 ? 'Bred' : t.fitness < 0 ? 'Strike' : 'Kept'}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="board__legend">
        <span className="note">
          <span className="note__dot" /> Cull line at −0.3. Two strikes in a row remove a team.
        </span>
      </p>
    </div>
  );
}
