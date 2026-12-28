import { useEffect, useState } from 'react';
import { Code } from '../components/Copy';
import { api, type Site } from '../lib/api';

interface Settings {
  enabled: boolean;
  sample: number;
  consent: 'europe' | 'everyone' | 'nobody';
  maskText: boolean;
  exclude: string[];
  storageReady: boolean;
}

export function ReplaySettings({ site, origin }: { site: Site; origin: string }) {
  const url = `/api/sites/${site.id}/replay-settings`;
  const [s, setS] = useState<Settings | null>(null);
  const [skip, setSkip] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const show = (x: Settings) => {
    setS(x);
    setSkip(x.exclude.join('\n'));
  };
  useEffect(() => {
    api<Settings>(url).then(show, (e) => setNote({ ok: false, text: e.message }));
  }, [url]);

  if (!s) return <p className="text-sm text-stone-500">{note?.text ?? 'Loading…'}</p>;
  const set = (x: Partial<Settings>) => {
    setS({ ...s, ...x });
    setNote(null);
  };
  const save = async () => {
    setSaving(true);
    try {
      show(await api<Settings>(url, { method: 'PUT', json: { ...s, exclude: skip.split('\n').map((l) => l.trim()).filter(Boolean) } }));
      setNote({ ok: true, text: 'Saved. It can take a minute to reach your website.' });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
    setSaving(false);
  };

  const field = 'mt-1 block w-full rounded-lg border border-stone-200 bg-transparent px-3 py-2 text-sm';
  return (
    <div className="space-y-4 text-sm">
      {!s.storageReady && <p className="rounded-lg bg-amber-50 p-3 text-amber-700">Recording storage isn’t connected yet, so replay can’t be turned on.</p>}
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={s.enabled} disabled={!s.storageReady && !s.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        Record visits
      </label>
      <label className="block">
        Share of visits to record
        <select className={field} value={s.sample} onChange={(e) => set({ sample: Number(e.target.value) })}>
          {[...new Set([10, 25, 50, 100, s.sample])].sort((a, b) => a - b).map((n) => (
            <option key={n} value={n}>
              {n === 100 ? 'Every visit' : `${n}% of visits`}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Ask for consent first
        <select className={field} value={s.consent} onChange={(e) => set({ consent: e.target.value as Settings['consent'] })}>
          <option value="europe">Visitors in Europe</option>
          <option value="everyone">Everyone</option>
          <option value="nobody">Nobody</option>
        </select>
      </label>
      <p className="text-stone-500">
        Visitors who must agree are recorded only after your consent banner calls <code>minilyticsReplay.start()</code>.
      </p>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={s.maskText} onChange={(e) => set({ maskText: e.target.checked })} />
        Hide all page text (what visitors type is always hidden)
      </label>
      <label className="block">
        Pages to never record, one per line
        <textarea className={field} rows={3} placeholder={'/checkout*\n/account*'} value={skip} onChange={(e) => (setSkip(e.target.value), setNote(null))} />
      </label>
      <div className="flex items-center gap-3">
        <button className="rounded-lg bg-stone-100 px-4 py-2 font-medium hover:bg-stone-200 disabled:opacity-50" disabled={saving} onClick={save}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        {note && <span className={note.ok ? 'text-stone-500' : 'text-red-600'}>{note.text}</span>}
      </div>
      <p className="text-stone-600">Add this line to your website, right after the Minilytics script:</p>
      <Code>{`<script defer data-website-id="${site.id}" src="${origin}/js/replay.js"></script>`}</Code>
    </div>
  );
}
