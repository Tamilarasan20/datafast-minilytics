import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync('public/js/replay.js', 'utf8');

/** Runs the recorder on a pretend page. `answer` gives the status for each piece sent. */
function record(answer: (body: Uint8Array) => number) {
  const sent: { url: string; body: Uint8Array }[] = [];
  const page = { hostname: 'example.com', pathname: '/', href: 'https://example.com/' };
  const win = {
    location: page,
    navigator: {},
    CompressionStream,
    addEventListener() {},
    minilytics: { attribution: () => ({ ml_session_id: 'session-0001' }) },
    rrwebRecord: {
      record({ emit }: { emit: (e: object) => void }) {
        emit({ type: 4, data: {}, timestamp: 1 });
        emit({ type: 2, data: { text: 'héllo' }, timestamp: 2 });
        return () => {};
      },
    },
  };
  const doc = { currentScript: { src: 'https://m.test/js/replay.js', getAttribute: (k: string) => (k === 'data-website-id' ? 'site_one1' : null) }, addEventListener() {} };
  const fetch = async (url: string, init: RequestInit) => {
    if (url.includes('/config')) return Response.json({ on: true, sample: 100, maskText: false, exclude: [], wait: false, maxMs: 1e9 });
    const body = new Uint8Array(await (init.body as Blob).arrayBuffer());
    sent.push({ url, body });
    return new Response(null, { status: answer(body) });
  };
  const ended = vi.fn();
  const run = new Function('window', 'document', 'fetch', 'localStorage', 'setInterval', 'clearInterval', 'setTimeout', source);
  run(win, doc, fetch, { getItem: () => null }, () => 1, ended, (f: () => void) => setTimeout(f, 0));
  return { sent, ended };
}

const zipped = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;

describe('session replay recorder', () => {
  it('sends gzip when it arrives whole', async () => {
    const { sent } = record(() => 202);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(zipped(sent[0].body)).toBe(true);
  });

  it('sends a damaged piece again at once, as JSON', async () => {
    const { sent } = record((b) => (zipped(b) ? 422 : 202));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].url).toBe(sent[0].url); // the same piece, so nothing is missing
    expect(JSON.parse(new TextDecoder().decode(sent[1].body))).toMatchObject([{ type: 4 }, { type: 2, data: { text: 'héllo' } }]);
  });

  it('gives up when JSON is refused too', async () => {
    const { sent, ended } = record(() => 422);
    await vi.waitFor(() => expect(ended).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(2);
  });
});
