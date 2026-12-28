import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/worker/env';
import { forgetAllSites } from '../../src/worker/env';
import worker from '../../src/worker/fork/index';
import { MAX_DAY_BYTES, MAX_VISIT_BYTES } from '../../src/worker/fork/replay';
import { d1, schemaDb } from '../helpers/sqlite-d1';

const BUCKET = 'https://acc.r2.cloudflarestorage.com/replays-test';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const SITE = 'site_one1';
const OTHER = 'site_two2';
const SID = 'session-0001';
const VID = 'visitor-0001';
const PAGE = '1700000000000';

let files: Map<string, Uint8Array>;
let storageDown: boolean;
beforeEach(() => {
  forgetAllSites();
  files = new Map();
  storageDown = false;
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=key\/\d{8}\/auto\/s3\/aws4_request/);
    if (storageDown) return new Response('', { status: 500 });
    const key = String(url).slice(BUCKET.length + 1);
    if (init.method === 'PUT') files.set(key, new Uint8Array(init.body as ArrayBuffer));
    if (init.method === 'DELETE') files.delete(key);
    if (init.method !== 'GET') return new Response(null, { status: init.method === 'PUT' ? 200 : 204 });
    return files.has(key) ? new Response(files.get(key) as BodyInit) : new Response('', { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function setup({ storage = true } = {}) {
  const db = schemaDb();
  const site = db.prepare("INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at) VALUES (?, 'Ex', ?, 'UTC', 'USD', ?, 1)");
  site.run(SITE, 'example.com', 'k1');
  site.run(OTHER, 'other.com', 'k2');
  const env = {
    DB: d1(db),
    ADMIN_PASSWORD: 'a-long-test-password',
    SESSION_SECRET: 'x'.repeat(40),
    ...(storage && { REPLAY_S3_URL: BUCKET, REPLAY_S3_KEY_ID: 'key', REPLAY_S3_SECRET: 'secret' }),
  } as unknown as Env;
  const waiting: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waiting.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://m.test${path}`, init), env, ctx);
  const r = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"a-long-test-password"}' });
  const cookie = { Cookie: r.headers.get('set-cookie')!.split(';')[0] };
  const settings = (x: object = {}) =>
    call(`/api/sites/${SITE}/replay-settings`, {
      method: 'PUT',
      headers: { ...cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, sample: 100, consent: 'europe', maskText: true, exclude: [], ...x }),
    });
  const visitor = { Origin: 'https://www.example.com', 'User-Agent': UA, 'CF-Connecting-IP': '203.0.113.9' };
  const config = async (h: Record<string, string> = {}) => (await call(`/api/replay/config?w=${SITE}`, { headers: { ...visitor, ...h } })).json() as Promise<any>;
  const send = (body: BodyInit = '[]', { n = 0, h = {}, w = SITE, s = SID }: { n?: number; h?: Record<string, string>; w?: string; s?: string } = {}) =>
    call(`/api/replay?w=${w}&s=${s}&p=${PAGE}&n=${n}`, { method: 'POST', headers: { ...visitor, ...h }, body });
  const visit = () => db.prepare("INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, source, channel) VALUES (?, ?, ?, ?, ?, 'Direct', 'Direct')").run(SITE, SID, VID, Date.now(), Date.now());
  const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  return { db, call, cookie, settings, config, send, visit, count, waiting };
}

describe('session replay', () => {
  it('is off until the owner turns it on, and needs storage for that', async () => {
    const a = await setup();
    a.visit();
    expect(await a.config()).toEqual({ on: false });
    expect((await a.send()).status).toBe(403);
    expect(files.size).toBe(0);
    expect((await a.settings()).status).toBe(200);
    expect(await a.config()).toMatchObject({ on: true, sample: 100, maskText: true });

    const b = await setup({ storage: false });
    expect((await b.settings()).status).toBe(400);
    expect((await b.settings({ enabled: false })).status).toBe(200);
  });

  it('asks for consent in Europe and wherever the country is unknown', async () => {
    const { settings, config } = await setup();
    await settings();
    expect((await config({ 'x-vercel-ip-country': 'DE' })).wait).toBe(true);
    expect((await config({ 'x-vercel-ip-country': 'US' })).wait).toBe(false);
    expect((await config()).wait).toBe(true);
    await settings({ consent: 'everyone' });
    expect((await config({ 'x-vercel-ip-country': 'US' })).wait).toBe(true);
    await settings({ consent: 'nobody' });
    expect((await config({ 'x-vercel-ip-country': 'DE' })).wait).toBe(false);
  });

  it('stores a visit and plays it back in order', async () => {
    const { call, cookie, settings, send, visit, waiting } = await setup();
    await settings();
    expect((await send()).status).toBe(409); // the pageview hasn't been counted yet
    visit();
    expect((await send('[2]', { n: 1 })).status).toBe(202);
    expect((await send('[1]', { n: 0 })).status).toBe(202);
    await Promise.all(waiting);
    const get = async (p: string) => call(`/api/sites/${SITE}/replays${p}`, { headers: cookie });
    expect(((await (await get(`?visitor=${VID}`)).json()) as any).replays).toMatchObject([{ id: SID, bytes: 6 }]);
    const { parts } = (await (await get(`/${SID}`)).json()) as { parts: string[] };
    expect(parts).toEqual([`${PAGE}-0000`, `${PAGE}-0001`]);
    expect(await (await get(`/${SID}/${parts[0]}`)).text()).toBe('[1]');
    expect((await get(`/${SID}/nope`)).status).toBe(404);
  });

  it('refuses other websites, bots, bad ids and the owner', async () => {
    const { call, cookie, settings, send, visit } = await setup();
    await settings();
    visit();
    expect((await send('[1]', { h: { Origin: 'https://evil.com' } })).status).toBe(403);
    expect((await send('[1]', { h: { 'User-Agent': 'Googlebot/2.1' } })).status).toBe(403);
    expect((await send('[1]', { w: OTHER })).status).toBe(403);
    expect((await send('[1]', { s: '../../etc' })).status).toBe(400);
    expect((await send('[1]', { n: 12345 })).status).toBe(400);
    expect((await send('')).status).toBe(400);
    // Using the dashboard marks this browser as the owner's.
    const own = { 'User-Agent': UA, 'CF-Connecting-IP': '203.0.113.9' };
    await call('/api/sites', { headers: { ...cookie, ...own } });
    await call('/api/auth/me', { headers: { ...cookie, ...own } });
    expect((await send('[1]')).status).toBe(403);
    expect(files.size).toBe(0);
  });

  it('stops at the limits for a visit, its length and the day', async () => {
    const { db, settings, send, visit } = await setup();
    await settings();
    visit();
    expect((await send(new Uint8Array(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await send('[1]')).status).toBe(202);
    db.prepare('UPDATE replays SET bytes = ?').run(MAX_VISIT_BYTES - 1);
    expect((await send('[1]', { n: 1 })).status).toBe(413);
    db.prepare('UPDATE replays SET bytes = 1, started_at = ?').run(Date.now() - 32 * 60_000);
    expect((await send('[1]', { n: 1 })).status).toBe(413);
    db.prepare('UPDATE replays SET bytes = ?, started_at = ?').run(MAX_DAY_BYTES, Date.now());
    expect((await send('[1]', { n: 1 })).status).toBe(413);
    expect(files.size).toBe(1);
  });

  it('asks the recorder to try again when storage is down', async () => {
    const { settings, send, visit, count } = await setup();
    await settings();
    visit();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    storageDown = true;
    expect((await send('[1]')).status).toBe(503);
    expect(count('replay_parts')).toBe(0);
    storageDown = false;
    expect((await send('[1]')).status).toBe(202);
    quiet.mockRestore();
  });

  it('refuses a damaged piece without storing or counting it', async () => {
    const { settings, send, visit, count } = await setup();
    await settings();
    visit();
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const zip = new Uint8Array(await new Response(new Blob(['[1]']).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    expect((await send(zip.filter((b) => b < 0x80))).status).toBe(422); // read as text, other bytes dropped
    expect((await send(new TextDecoder().decode(zip))).status).toBe(422); // … or replaced
    expect((await send('[1')).status).toBe(422);
    expect([files.size, count('replays'), count('replay_parts')]).toEqual([0, 0, 0]);
    expect((await send(zip)).status).toBe(202);
    expect((await send('[1]', { n: 1 })).status).toBe(202);
    quiet.mockRestore();
  });

  it('shows recordings to the owner of that site only', async () => {
    const { call, cookie, settings, send, visit } = await setup();
    await settings();
    visit();
    await send('[1]');
    const part = `/${SID}/${PAGE}-0000`;
    for (const p of [`?visitor=${VID}`, `/${SID}`, part]) expect((await call(`/api/sites/${SITE}/replays${p}`)).status).toBe(401);
    expect((await call(`/api/sites/${SITE}/replay-settings`)).status).toBe(401);
    expect((await call(`/api/sites/${SITE}/replays/${SID}`, { method: 'DELETE' })).status).toBe(401);
    expect((await call(`/api/sites/${OTHER}/replays${part}`, { headers: cookie })).status).toBe(404);
  });

  it('forgets after 7 days, on request, and with the site', async () => {
    const { db, call, cookie, settings, send, visit, count, waiting } = await setup();
    await settings();
    visit();
    const old = Date.now() - 8 * 86_400_000;
    db.prepare("INSERT INTO replays VALUES (?, 'old-session', ?, ?, ?, 5)").run(SITE, VID, old, old);
    db.prepare("INSERT INTO replay_parts VALUES (?, 'old-session', 'x', ?)").run(SITE, old);
    await send('[1]');
    await Promise.all(waiting);
    expect([count('replays'), count('replay_parts')]).toEqual([1, 1]);

    expect((await call(`/api/sites/${SITE}/replays/${SID}`, { method: 'DELETE', headers: cookie })).status).toBe(200);
    expect([files.size, count('replays'), count('replay_parts')]).toEqual([0, 0, 0]);

    await send('[1]');
    expect(files.size).toBe(1);
    expect((await call(`/api/sites/${SITE}`, { method: 'DELETE', headers: cookie })).status).toBe(200);
    expect([files.size, count('replays'), count('replay_settings')]).toEqual([0, 0, 0]);
  });
});
