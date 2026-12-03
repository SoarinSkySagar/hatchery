import { Link } from 'react-router-dom';

export function LogoMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="11.5" fill="var(--water-pale)" stroke="currentColor" strokeWidth="3" />
      <circle cx="22" cy="10" r="3.6" fill="var(--tag)" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export default function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="logo" aria-label="Hatchery home">
      <LogoMark />
      <span className="logo__word">Hatchery</span>
    </Link>
  );
}
