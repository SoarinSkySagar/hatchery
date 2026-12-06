import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import Logo from './Logo';
import Arrow from './Arrow';
import Account from './Account';
import AppLink from './AppLink';

const LINKS = [
  { to: '/how-it-works', label: 'How it works' },
  { to: '/templates', label: 'Templates' },
  { to: '/api', label: 'API' },
];

export default function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const overHero = pathname === '/';

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => setOpen(false), [pathname]);

  return (
    <header className="nav" data-scrolled={scrolled || !overHero} data-open={open}>
      <div className="container nav__inner">
        <Logo />
        <nav className="nav__links" aria-label="Primary">
          {LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className="nav__link">
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="nav__actions">
          <Account />
          <AppLink to="/app" className="btn btn--sm">
            Open dashboard <Arrow />
          </AppLink>
        </div>
        <button
          type="button"
          className="nav__toggle"
          aria-expanded={open}
          aria-controls="mobile-menu"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="sr-only">Menu</span>
          <span className="nav__bars" aria-hidden="true" />
        </button>
      </div>
      <div id="mobile-menu" className="nav__sheet" hidden={!open}>
        <div className="container">
          {LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className="nav__sheet-link">
              {l.label}
            </NavLink>
          ))}
          <div className="nav__sheet-actions">
            <Account inline size="md" />
            <AppLink to="/app" className="btn">
              Open dashboard <Arrow />
            </AppLink>
          </div>
        </div>
      </div>
    </header>
  );
}
