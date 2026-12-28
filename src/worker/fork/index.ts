import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import upstream from '../index';
import { requireSite } from '../auth';
import type { AppEnv } from '../env';
import { makeCtx } from '../stats';
import { statsBreakdownApi, statsOverviewApi } from './api-stats';
import { crawlerStats, handleCrawlerApi, parseCrawlerQuery } from './crawlers';
import { handleMcp } from './mcp-key';
import { withPeople } from './people';
import { forgetSiteReplays, getReplaySettings, listReplays, removeReplay, replayConfig, replayPart, replayParts, replayUpload, saveReplaySettings } from './replay';

// This fork's Worker: its own routes first, everything else goes to upstream's app untouched. See FORK.md.
const app = new Hono<AppEnv>();
const toUpstream = (c: Context<AppEnv>) => upstream.fetch(c.req.raw, c.env, c.executionCtx);

// Same headers upstream puts on its API answers.
const apiHeaders = async (c: Context<AppEnv>, next: () => Promise<void>) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Cache-Control', 'no-store');
};
for (const p of ['/api/v1/crawlers', '/api/v1/stats/*', '/api/mcp', '/api/mcp/*', '/api/sites/:id/crawlers', '/api/replay', '/api/replay/*', '/api/sites/:id/replay-settings', '/api/sites/:id/replays', '/api/sites/:id/replays/*']) app.use(p, apiHeaders);

app.post('/api/v1/crawlers', handleCrawlerApi);
// Read-only stats for servers, with the site API key (same numbers as the dashboard).
app.get('/api/v1/stats/overview', statsOverviewApi);
app.get('/api/v1/stats/breakdown', statsBreakdownApi);

// MCP server authenticated with the site API key (upstream's own, with OAuth, is at /mcp).
const mcpCors = cors({
  origin: '*',
  allowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'Accept', 'Mcp-Protocol-Version', 'Mcp-Session-Id'],
  maxAge: 86400,
});
app.use('/api/mcp', mcpCors);
app.use('/api/mcp/*', mcpCors);
app.all('/api/mcp', handleMcp);
app.all('/api/mcp/:key', handleMcp);

app.get('/api/sites/:id/crawlers', requireSite, async (c) => c.json(await crawlerStats(makeCtx(c), parseCrawlerQuery(c.req.query()))));

// Session replay: the recorder on the website (any origin; the site's domain is checked inside), then the dashboard.
const replayCors = cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 });
app.use('/api/replay', replayCors);
app.use('/api/replay/*', replayCors);
app.get('/api/replay/config', replayConfig);
app.post('/api/replay', replayUpload);
app.get('/api/sites/:id/replay-settings', requireSite, getReplaySettings);
app.put('/api/sites/:id/replay-settings', requireSite, saveReplaySettings);
app.get('/api/sites/:id/replays', requireSite, listReplays);
app.get('/api/sites/:id/replays/:sid', requireSite, replayParts);
app.get('/api/sites/:id/replays/:sid/:part', requireSite, replayPart);
app.delete('/api/sites/:id/replays/:sid', requireSite, removeReplay);

// Upstream checks access and deletes the site; its crawler hits and recordings go with it.
app.delete('/api/sites/:id', async (c) => {
  const res = await toUpstream(c);
  if (res.ok) {
    await c.env.DB.prepare('DELETE FROM crawler_hits WHERE site_id = ?').bind(c.req.param('id')).run();
    await forgetSiteReplays(c.env, c.req.param('id'));
  }
  return res;
});

// The dashboard's numbers, without likely bots unless the "Real people" switch is off.
const people = withPeople(upstream.fetch);
for (const base of ['/api/sites/:id', '/api/share/:token']) {
  for (const p of ['overview', 'breakdown', 'customers', 'visitors', 'funnels/:fid/stats']) app.get(`${base}/${p}`, people);
}

app.all('*', toUpstream);

app.onError((err, c) => {
  console.error(err);
  if (/daily row (read|write) limit/i.test(err.message)) {
    return c.json({ error: "The database hit Cloudflare's free daily limit. It resets at 00:00 UTC, or upgrade to Workers Paid." }, 503);
  }
  return c.json({ error: 'Something went wrong. Try again in a moment.' }, 500);
});

// Keep anything else upstream may export later (cron handlers, Durable Object classes).
export * from '../index';
export default { ...upstream, fetch: app.fetch };
