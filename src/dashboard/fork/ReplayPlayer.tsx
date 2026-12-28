import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';

/** The parts of rrweb's player used here. It's loaded from /js only when a replay is opened. */
interface Replayer {
  play(at?: number): void;
  pause(at?: number): void;
  destroy(): void;
  setConfig(c: { speed?: number; skipInactive?: boolean }): void;
  getCurrentTime(): number;
  getMetaData(): { totalTime: number };
  on(event: string, fn: (x: any) => void): void;
}
type ReplayEvent = { type: number; timestamp: number };
declare global {
  interface Window {
    rrwebReplay?: { Replayer: new (events: ReplayEvent[], config: Record<string, unknown>) => Replayer };
  }
}

const SPEEDS = [1, 2, 4, 8];

let library: Promise<void> | null = null;
function loadLibrary() {
  library ??= new Promise<void>((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/js/rrweb-replay.css';
    const js = document.createElement('script');
    js.src = '/js/rrweb-replay.min.js';
    js.onload = () => resolve();
    js.onerror = () => {
      library = null;
      reject(new Error('The player could not be loaded. Try again.'));
    };
    document.head.appendChild(css);
    document.head.appendChild(js);
  });
  return library;
}

async function readPart(url: string): Promise<ReplayEvent[]> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(res.status === 404 ? 'This recording was deleted.' : 'The recording could not be loaded. Try again.');
  const bytes = new Uint8Array(await res.arrayBuffer());
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  try {
    const text = zipped ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(bytes);
    return JSON.parse(text);
  } catch {
    throw new Error('This recording arrived damaged and can’t be played.');
  }
}

async function loadEvents(base: string): Promise<ReplayEvent[]> {
  const { parts } = await api<{ parts: string[] }>(base);
  const all: ReplayEvent[] = [];
  // A few at a time, in order.
  for (let i = 0; i < parts.length; i += 6) {
    for (const events of await Promise.all(parts.slice(i, i + 6).map((p) => readPart(`${base}/${p}`)))) all.push(...events);
  }
  return all.sort((a, b) => a.timestamp - b.timestamp);
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function ReplayPlayer({ siteId, sessionId, title, onClose }: { siteId: string; sessionId: string; title: string; onClose: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<Replayer | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | { error: string }>('loading');
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [total, setTotal] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [skip, setSkip] = useState(true);

  useEffect(() => {
    let alive = true;
    let watcher: ResizeObserver | null = null;
    (async () => {
      const [events] = await Promise.all([loadEvents(`/api/sites/${siteId}/replays/${sessionId}`), loadLibrary()]);
      const root = stage.current;
      if (!alive || !root) return;
      // Playback needs a full picture of the page (type 2) and something after it.
      if (events.length < 2 || !events.some((e) => e.type === 2)) return setState('empty');
      const r = new window.rrwebReplay!.Replayer(events, { root, speed: 1, skipInactive: true, mouseTail: false, showWarning: false });
      player.current = r;
      let w = 0;
      let h = 0;
      const fit = () => {
        const wrap = root.querySelector<HTMLElement>('.replayer-wrapper');
        if (!wrap || !w || !h) return;
        const scale = Math.min(root.clientWidth / w, root.clientHeight / h, 1);
        wrap.style.position = 'absolute';
        wrap.style.transformOrigin = 'top left';
        wrap.style.transform = `translate(${(root.clientWidth - w * scale) / 2}px, ${(root.clientHeight - h * scale) / 2}px) scale(${scale})`;
      };
      r.on('resize', (d: { width: number; height: number }) => {
        w = d.width;
        h = d.height;
        fit();
      });
      r.on('finish', () => setPlaying(false));
      watcher = new ResizeObserver(fit);
      watcher.observe(root);
      setTotal(r.getMetaData().totalTime);
      setState('ready');
      r.play(0);
      setPlaying(true);
    })().catch((e) => alive && setState({ error: e.message }));
    return () => {
      alive = false;
      watcher?.disconnect();
      player.current?.destroy();
      player.current = null;
    };
  }, [siteId, sessionId]);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => player.current && setTime(Math.min(player.current.getCurrentTime(), total)), 200);
    return () => clearInterval(t);
  }, [playing, total]);

  const toggle = useCallback(() => {
    const r = player.current;
    if (!r) return;
    if (playing) r.pause();
    else r.play(time >= total - 50 ? 0 : time);
    setPlaying(!playing);
  }, [playing, time, total]);

  const seek = (ms: number) => {
    setTime(ms);
    if (playing) player.current?.play(ms);
    else player.current?.pause(ms);
  };

  const button = 'rounded-lg px-2.5 py-1 text-sm font-medium transition-colors hover:bg-stone-100';
  return (
    <Modal open onClose={onClose} width="max-w-6xl" title={title}>
      <div ref={stage} className="relative h-[60vh] overflow-hidden rounded-xl bg-stone-100">
        {state !== 'ready' && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-stone-500">
            {state === 'loading' ? 'Loading the recording…' : state === 'empty' ? 'This visit was too short to replay.' : state.error}
          </div>
        )}
      </div>
      {state === 'ready' && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button className={`${button} w-16 bg-stone-100`} onClick={toggle}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <span className="text-sm tabular-nums text-stone-500">
            {clock(time)} / {clock(total)}
          </span>
          <input
            type="range"
            aria-label="Position"
            className="min-w-[120px] flex-1"
            min={0}
            max={total}
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
          />
          <div className="flex">
            {SPEEDS.map((x) => (
              <button
                key={x}
                aria-pressed={speed === x}
                className={`${button} ${speed === x ? 'bg-stone-100' : 'text-stone-500'}`}
                onClick={() => {
                  setSpeed(x);
                  player.current?.setConfig({ speed: x });
                }}
              >
                {x}x
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-sm text-stone-600">
            <input
              type="checkbox"
              checked={skip}
              onChange={(e) => {
                setSkip(e.target.checked);
                player.current?.setConfig({ skipInactive: e.target.checked });
              }}
            />
            Skip quiet parts
          </label>
        </div>
      )}
    </Modal>
  );
}
