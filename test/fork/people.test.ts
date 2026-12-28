import { beforeEach, describe, expect, it } from 'vitest';
import { BOTS_FILTER, BOTS_SHOWN } from '../../src/shared/fork/people';
import { forgetAllSites, type Env } from '../../src/worker/env';
import worker from '../../src/worker/fork/index';
import { d1, schemaDb } from '../helpers/sqlite-d1';

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const TOKEN = 'abcdefgh12345678';
const T = Date.now() - 3_600_000;

beforeEach(() => forgetAllSites());

async function setup() {
  const db = schemaDb();
  db.prepare("INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at, share_token) VALUES ('s1', 'Ex', 'example.com', 'UTC', 'USD', 'k', 1, ?)").run(TOKEN);
  const visit = (id: string, x: { duration?: number; pageviews?: number; goals?: number; seen?: number; channel?: string } = {}) => {
    db.prepare(
      "INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, duration, pageviews, goals, source, channel, os) VALUES ('s1', ?, ?, ?, ?, ?, ?, ?, 'Direct/None', ?, ?)",
    ).run(id, `v-${id}`, T, x.seen ?? T, x.duration ?? 0, x.pageviews ?? 1, x.goals ?? 0, x.channel ?? 'Direct', id);
    db.prepare("INSERT INTO events (site_id, session_id, visitor_id, ts, type, path) VALUES ('s1', ?, ?, ?, 'pageview', '/')").run(id, `v-${id}`, T);
  };
  const pay = (id: string, session: string | null, amount: number) =>
    db
      .prepare("INSERT INTO payments (id, site_id, provider, ts, amount, currency, visitor_id, session_id) VALUES (?, 's1', 'api', ?, ?, 'USD', ?, ?)")
      .run(id, T, amount, session && `v-${session}`, session);
  const replay = (id: string, ms: number) =>
    db.prepare("INSERT INTO replays (site_id, session_id, visitor_id, started_at, last_at, bytes) VALUES ('s1', ?, ?, ?, ?, 1)").run(id, `v-${id}`, T, T + ms);

  visit('bot1');
  visit('bot2');
  visit('stayed', { duration: 9000, channel: 'Organic Search' });
  visit('browsed', { pageviews: 2 });
  visit('goal', { goals: 1 });
  visit('clicked', { seen: T + 500 });
  visit('recorded');
  replay('recorded', 8000);
  visit('blip');
  replay('blip', 0);
  visit('buyer');
  pay('p1', 'buyer', 1000);
  pay('p2', null, 500); // not linked to any visit

  const env = { DB: d1(db), ADMIN_PASSWORD: 'a-long-test-password', SESSION_SECRET: 'x'.repeat(40) } as unknown as Env;
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://m.test${path}`, init), env, ctx);
  const r = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"a-long-test-password"}' });
  const headers = { Cookie: r.headers.get('set-cookie')!.split(';')[0] };
  const get = async (path: string, filters?: object, base = '/api/sites/s1') => {
    const q = new URLSearchParams({ period: '7d', ...(filters && { filters: JSON.stringify(filters) }) });
    const res = await call(`${base}/${path}${path.includes('?') ? '&' : '?'}${q}`, { headers });
    expect(res.status, path).toBe(200);
    return (await res.json()) as any;
  };
  return { db, call, get };
}

const ON = undefined; // the default
const OFF = { [BOTS_FILTER]: BOTS_SHOWN };
const REAL = ['browsed', 'buyer', 'clicked', 'goal', 'recorded', 'stayed'];

describe('real people', () => {
  it('counts everyone while the switch is off', async () => {
    const { get } = await setup();
    expect((await get('overview', OFF)).current.visitors).toBe(9);
    expect((await get('breakdown?dim=os', OFF)).length).toBe(9);
    expect((await get('overview', OFF, `/api/share/${TOKEN}`)).current.visitors).toBe(9);
    expect((await get('overview', { [BOTS_FILTER]: 'hidden' })).current.visitors).toBe(REAL.length); // links from before it was the default
  });

  it('leaves out only visits where nothing happened, in every list', async () => {
    const { db, get } = await setup();
    expect((await get('overview?compare=1', ON)).current.visitors).toBe(REAL.length);
    expect((await get('breakdown?dim=os', ON)).map((r: any) => r.label).sort()).toEqual(REAL);
    expect((await get('breakdown?dim=page', ON))[0].visitors).toBe(REAL.length);
    expect((await get('visitors', ON)).map((v: any) => v.os).sort()).toEqual(REAL);
    db.prepare("INSERT INTO funnels (id, site_id, name, steps, created_at) VALUES ('f1', 's1', 'F', ?, 1)").run(JSON.stringify([{ type: 'page', value: '/' }, { type: 'goal', value: 'x' }]));
    expect((await get('funnels/f1/stats', ON))[0].visitors).toBe(REAL.length);
    expect((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(9);
  });

  it('keeps all revenue, also from payments not linked to a visit', async () => {
    const { get } = await setup();
    const [off, on] = [await get('overview', OFF), await get('overview', ON)];
    expect(on.current).toMatchObject({ revenue: 1500, payments: 2, customers: off.current.customers });
    expect(on.series.reduce((n: number, s: any) => n + s.revenue, 0)).toBe(1500);
    expect((await get('customers', ON)).map((p: any) => p.id).sort()).toEqual(['p1', 'p2']);
    // Cards only ever credit linked payments, with or without the switch.
    const byOs = (rows: any[]) => rows.reduce((n, r) => n + r.revenue, 0);
    expect(byOs(await get('breakdown?dim=os', ON))).toBe(byOs(await get('breakdown?dim=os', OFF)));
  });

  it('works together with other filters', async () => {
    const { get } = await setup();
    const direct = (await get('overview', { channel: 'Direct' })).current;
    expect(direct).toMatchObject({ visitors: REAL.length - 1, revenue: 1000 });
    expect((await get('overview', { channel: 'Organic Search' })).current).toMatchObject({ visitors: 1, revenue: 0 });
  });

  it('works on shared links and never opens up a private one', async () => {
    const { call, get } = await setup();
    expect((await get('overview', ON, `/api/share/${TOKEN}`)).current.visitors).toBe(REAL.length);
    expect((await call('/api/sites/s1/overview?filters=broken')).status).toBe(401);
    expect((await call(`/api/share/${TOKEN}/visitors`)).status).toBe(404);
  });
});
