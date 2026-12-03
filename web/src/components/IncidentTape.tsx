import { useEffect, useRef, useState } from 'react';
import type { LogLine } from '../data/demo';

/** A log tape that prints line by line when it scrolls into view. */
export default function IncidentTape({ lines, speed = 1100 }: { lines: LogLine[]; speed?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setShown(lines.length);
      return;
    }
    const timers: number[] = [];
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !started.current) {
          started.current = true;
          lines.forEach((_, i) => {
            timers.push(window.setTimeout(() => setShown(i + 1), 250 + i * speed));
          });
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      timers.forEach(clearTimeout);
    };
  }, [lines, speed]);

  return (
    <div className="tape" ref={ref} role="log" aria-label="Incident replay, synthetic data">
      <div className="tape__bar">
        <span>Log tape · epoch 14</span>
        <span className="tape__flag">Synthetic</span>
      </div>
      <ol className="tape__lines">
        {lines.map((l, i) => (
          <li
            key={l.t + l.agent + i}
            className="tape__line"
            data-tone={l.tone ?? 'plain'}
            data-visible={i < shown}
            aria-hidden={i >= shown}
          >
            <span className="tape__t">{l.t}</span>
            <span className="tape__chain">{l.chain}</span>
            <span className="tape__body">
              <span className="tape__agent">{l.agent}</span> <span className="tape__kind">{l.kind}</span> {l.text}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
