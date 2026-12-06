import { useState } from 'react';
import { apiErrorText } from '../data/api';
import { useSession, type Visibility } from '../data/session';

/** The owner's "Visibility: Public / Private" switch (POST /api/me/visibility). */
export default function VisibilityControl() {
  const { session, setVisibility } = useSession();
  const [busy, setBusy] = useState<Visibility | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current: Visibility = session?.visibility ?? 'public';

  async function choose(v: Visibility) {
    if (v === current || busy) return;
    setBusy(v);
    setError(null);
    try {
      await setVisibility(v);
    } catch (e) {
      setError(`Visibility not changed: ${apiErrorText(e)}.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel vis" aria-labelledby="vis-label">
      <div className="panel__body vis__body">
        <h2 className="fund__sub vis__label" id="vis-label">Visibility</h2>
        <p className="action-note vis__what">
          <strong>Public / Private</strong> sets who can view your tree on Hatchery. Takes effect at once; free, no wallet needed.
        </p>
        <div className="seg" role="group" aria-labelledby="vis-label">
          {(['public', 'private'] as const).map((v) => (
            <button key={v} type="button" className="seg__btn" aria-pressed={current === v} disabled={!!busy} onClick={() => void choose(v)}>
              {busy === v ? 'Saving…' : v === 'public' ? 'Public' : 'Private'}
            </button>
          ))}
        </div>
        <p className="vis__note">
          {current === 'public' ? 'Anyone can find and view your tree.' : 'Only you can see your tree on Hatchery.'} ENS names and records stay public on chain; private only hides the tree on Hatchery.
        </p>
        {error && <p className="field__hint field__hint--bad vis__error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
