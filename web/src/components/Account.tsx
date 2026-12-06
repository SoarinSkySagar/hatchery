import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../data/session';
import { rootNameOf } from '../data/username';
import { NETWORKS, shortAddress } from '../data/wallet';

/** `<username>.hatchery.eth`, or the short address while the wallet has no username. */
export function useAccountLabel(): string | null {
  const { session } = useSession();
  if (!session) return null;
  return session.username ? rootNameOf(session.username) : shortAddress(session.address);
}

/**
 * "Sign in" when signed out; otherwise the account name with a small menu (your tree, sign out).
 * `inline` lays the same items out flat, for the phone menu sheet.
 */
export default function Account({ inline = false, size = 'sm' }: { inline?: boolean; size?: 'sm' | 'md' }) {
  const { session, signOut } = useSession();
  const label = useAccountLabel();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const btn = size === 'sm' ? 'btn btn--ghost btn--sm' : 'btn btn--ghost';
  if (!session || !label) {
    return (
      <Link to="/signin" className={btn}>
        Sign in
      </Link>
    );
  }

  const network = NETWORKS[session.kind].add.chainName;
  const items = (
    <>
      <p className="acct__who">
        {session.username && <span className="mono">{shortAddress(session.address)}</span>}
        <span className="acct__net">{network}{session.accountId ? ` · ${session.accountId}` : ''}</span>
      </p>
      {session.username ? (
        <Link to="/app" className="acct__item" onClick={() => setOpen(false)}>
          Your tree
        </Link>
      ) : (
        <Link to="/signin" className="acct__item" onClick={() => setOpen(false)}>
          Choose your username
        </Link>
      )}
      <p className="acct__hint">Sign out forgets this sign-in in this browser. Your tree keeps running.</p>
      <button
        type="button"
        className="acct__item"
        onClick={() => {
          setOpen(false);
          signOut();
        }}
      >
        Sign out
      </button>
    </>
  );

  if (inline) {
    return (
      <div className="acct acct--inline">
        <p className="acct__name mono">{label}</p>
        {items}
      </div>
    );
  }

  return (
    <div className="acct" ref={box}>
      <button type="button" className={`${btn} acct__toggle`} aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((v) => !v)}>
        <span className="acct__label mono">{label}</span>
        <span className="acct__caret" aria-hidden="true" />
        <span className="sr-only">, account menu</span>
      </button>
      <div id={menuId} className="acct__menu" hidden={!open}>
        {items}
      </div>
    </div>
  );
}
