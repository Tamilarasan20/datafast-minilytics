import { describe, expect, it } from 'vitest';
import type { Env, Site } from '../../src/worker/env';
import worker from '../../src/worker/fork/index';
import { BREAKDOWN_DIMENSIONS } from '../../src/worker/fork/dimensions';
import { breakdown, ctxFor } from '../../src/worker/stats';
import { d1, schemaDb } from '../helpers/sqlite-d1';

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const KEY = 'ml_testkey';

function setup() {
  const db = schemaDb();
  db.prepare("INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at) VALUES ('s1', 'Ex', 'example.com', 'UTC', 'USD', ?, 1)").run(KEY);
  const env = { DB: d1(db), ADMIN_PASSWORD: 'a-long-test-password', SESSION_SECRET: 'x'.repeat(40) } as unknown as Env;
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://m.test${path}`, init), env, ctx);
  const login = async () => {
    const r = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'a-long-test-password' }),
    });
    expect(r.status).toBe(200);
    return { Cookie: r.headers.get('set-cookie')!.split(';')[0] };
  };
  const hits = () => (db.prepare('SELECT COUNT(*) AS n FROM crawler_hits').get() as { n: number }).n;
  return { env, call, login, hits };
}
const auth = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const hit = { method: 'POST', headers: auth, body: JSON.stringify({ ua: 'GPTBot/1.2', path: '/pricing' }) };

describe('fork worker', () => {
  it('records crawler hits, shows them to the owner only, and deletes them with the site', async () => {
    const { call, login, hits } = setup();
    expect(await (await call('/api/v1/crawlers', hit)).json()).toEqual({ ok: true, recorded: 1 });

    expect((await call('/api/sites/s1/crawlers?category=training')).status).toBe(401);
    const cookie = await login();
    const r = await call('/api/sites/s1/crawlers?category=training', { headers: cookie });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(((await r.json()) as any).totals.training).toBe(1);

    expect((await call('/api/sites/s1', { method: 'DELETE' })).status).toBe(401);
    expect(hits()).toBe(1);
    expect((await call('/api/sites/s1', { method: 'DELETE', headers: cookie })).status).toBe(200);
    expect(hits()).toBe(0);
  });

  it('serves the stats API and the API-key MCP server', async () => {
    const { call } = setup();
    expect((await call('/api/v1/stats/overview')).status).toBe(401);
    expect((await call('/api/v1/stats/overview', { headers: auth })).status).toBe(200);
    const mcp = await call('/api/mcp', { method: 'POST', headers: auth, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    expect(((await mcp.json()) as any).result.tools.length).toBeGreaterThan(0);
  });

  it('hands everything else to upstream', async () => {
    const { call } = setup();
    expect((await call('/api/nope')).status).toBe(404);
    expect((await call('/.well-known/oauth-authorization-server')).status).toBe(200);
  });

  it('lists only dimensions upstream still supports', async () => {
    const { env } = setup();
    const site = (await env.DB.prepare("SELECT * FROM sites WHERE id = 's1'").first<Site>())!;
    for (const dim of BREAKDOWN_DIMENSIONS) expect(await breakdown(ctxFor(env.DB, site, { period: '30d' }), dim), dim).toEqual([]);
  });
});
