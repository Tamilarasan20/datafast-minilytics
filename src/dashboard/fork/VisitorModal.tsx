import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { VisitorModal as Upstream } from '../components/VisitorModal';
import { useDash } from '../lib/context';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { ReplayPlayer } from './ReplayPlayer';

interface Replay {
  id: string;
  started_at: number;
  last_at: number;
}

/** Stands in for components/VisitorModal (see fork/vite.config.ts): the same profile, with the visitor's recordings on top. */
export function VisitorModal(props: { visitorId: string | null; onClose: () => void }) {
  const { visitorId, onClose } = props;
  const { site } = useDash();
  const around = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [replays, setReplays] = useState<Replay[]>([]);
  const [watching, setWatching] = useState<Replay | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setReplays([]);
    if (!visitorId) return;
    let alive = true;
    // Without recordings the profile looks as it always did, so a failure here stays quiet.
    api<{ replays: Replay[] }>(`/api/sites/${site.id}/replays?visitor=${encodeURIComponent(visitorId)}`).then((r) => alive && setReplays(r.replays), () => {});
    return () => {
      alive = false;
    };
  }, [site.id, visitorId]);

  // Upstream's profile has no place for extras: put one at the top of its scrolling part.
  useLayoutEffect(() => {
    const body = around.current?.querySelector('[role=dialog] > div:last-child');
    if (!body) return setSlot(null);
    const el = document.createElement('div');
    body.insertBefore(el, body.firstChild);
    setSlot(el);
    return () => {
      el.remove();
    };
  }, [visitorId]);

  // Esc closes the player only, not the profile under it.
  const closeProfile = useCallback(() => {
    if (!watching) onClose();
  }, [watching, onClose]);
  const closePlayer = useCallback(() => setWatching(null), []);

  const remove = async (r: Replay) => {
    if (!window.confirm('Delete this recording? This can’t be undone.')) return;
    setError('');
    try {
      await api(`/api/sites/${site.id}/replays/${r.id}`, { method: 'DELETE' });
      setReplays((list) => list.filter((x) => x.id !== r.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <div ref={around}>
        <Upstream visitorId={visitorId} onClose={closeProfile} />
      </div>
      {slot &&
        replays.length > 0 &&
        createPortal(
          <div className="mb-6 rounded-xl border border-stone-100 p-4 text-sm">
            <div className="mb-2 font-semibold">Session replays</div>
            {replays.map((r) => (
              <div key={r.id} className="flex items-center gap-3 py-1">
                <span className="flex-1 text-stone-600">{fmtDateTime(r.started_at, site.timezone)}</span>
                <button className="text-stone-400 hover:text-stone-700" onClick={() => remove(r)}>
                  Delete
                </button>
                <button className="rounded-lg bg-stone-100 px-3 py-1 font-medium hover:bg-stone-200" onClick={() => setWatching(r)}>
                  Watch replay
                </button>
              </div>
            ))}
            {error && <p className="mt-2 text-red-600">{error}</p>}
          </div>,
          slot,
        )}
      {watching && (
        <ReplayPlayer siteId={site.id} sessionId={watching.id} title={`Replay · ${fmtDateTime(watching.started_at, site.timezone)}`} onClose={closePlayer} />
      )}
    </>
  );
}
