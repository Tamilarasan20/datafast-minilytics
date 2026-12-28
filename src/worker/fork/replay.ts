import type { Context } from 'hono';
import { siteOwnerActive } from '../auth';
import { belongsTo } from '../collect';
import { getSite, type AppEnv } from '../env';
import { isBot } from '../lib/ua';
import { isOwnerVisit } from '../owner';
import { deletePart, getPart, partKey, putPart, storageReady, type ReplayEnv } from './replay-store';

const DAY = 86_400_000;
/** The bucket has a lifecycle rule with the same number of days. */
export const KEEP_MS = 7 * DAY;
export const MAX_VISIT_MS = 30 * 60_000;
export const MAX_VISIT_BYTES = 5 * 1024 * 1024;
export const MAX_DAY_BYTES = 500 * 1024 * 1024;
const MAX_PART_BYTES = 2 * 1024 * 1024;
/** Free Workers may make 50 outgoing requests per call. What's left over is removed by the bucket's lifecycle rule. */
const MAX_DELETES = 40;

const EUROPE = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH'.split(' '));
const CONSENT = ['europe', 'everyone', 'nobody'] as const;
const isId = (s: unknown): s is string => typeof s === 'string' && /^[\w-]{8,64}$/.test(s);

export interface ReplaySettings {
  enabled: boolean;
  sample: number;
  consent: (typeof CONSENT)[number];
  maskText: boolean;
  exclude: string[];
}

const OFF: ReplaySettings = { enabled: false, sample: 10, consent: 'europe', maskText: true, exclude: [] };
const envOf = (c: Context<AppEnv>) => c.env as ReplayEnv;

export async function readSettings(db: D1Database, siteId: string): Promise<ReplaySettings> {
  const r = await db
    .prepare('SELECT enabled, sample, consent, mask_text, exclude FROM replay_settings WHERE site_id = ?')
    .bind(siteId)
    .first<{ enabled: number; sample: number; consent: string; mask_text: number; exclude: string }>();
  if (!r) return OFF;
  return {
    enabled: r.enabled === 1,
    sample: r.sample,
    consent: CONSENT.find((x) => x === r.consent) ?? 'everyone',
    maskText: r.mask_text === 1,
    exclude: r.exclude.split('\n').filter(Boolean),
  };
}

// ---- dashboard: settings

export async function getReplaySettings(c: Context<AppEnv>) {
  return c.json({ ...(await readSettings(c.env.DB, c.get('site').id)), storageReady: storageReady(envOf(c)) });
}

export async function saveReplaySettings(c: Context<AppEnv>) {
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!b) return c.json({ error: 'invalid json' }, 400);
  const sample = Number(b.sample);
  const consent = CONSENT.find((x) => x === b.consent);
  if (!Number.isInteger(sample) || sample < 1 || sample > 100) return c.json({ error: 'Share of visits must be between 1 and 100.' }, 400);
  if (!consent || typeof b.enabled !== 'boolean' || typeof b.maskText !== 'boolean' || !Array.isArray(b.exclude)) {
    return c.json({ error: 'Some settings are missing.' }, 400);
  }
  if (b.enabled && !storageReady(envOf(c))) return c.json({ error: 'Connect the recording storage first.' }, 400);
  const exclude = b.exclude.map((p) => String(p).trim().slice(0, 200)).filter(Boolean).slice(0, 50);
  if (exclude.some((p) => !p.startsWith('/'))) return c.json({ error: 'Pages to skip must start with /, for example /checkout*' }, 400);
  await c.env.DB.prepare(
    `INSERT INTO replay_settings (site_id, enabled, sample, consent, mask_text, exclude, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id) DO UPDATE SET enabled = excluded.enabled, sample = excluded.sample, consent = excluded.consent,
       mask_text = excluded.mask_text, exclude = excluded.exclude, updated_at = excluded.updated_at`,
  )
    .bind(c.get('site').id, b.enabled ? 1 : 0, sample, consent, b.maskText ? 1 : 0, exclude.join('\n'), Date.now())
    .run();
  return getReplaySettings(c);
}

// ---- website: what the recorder may do, and what it sends

/** The site, when this request may be recorded at all. */
async function recordable(c: Context<AppEnv>) {
  const id = c.req.query('w');
  if (!isId(id) || !storageReady(envOf(c)) || isBot(c.req.header('user-agent') ?? '')) return null;
  const site = await getSite(c.env.DB, id);
  if (!site || !siteOwnerActive(c.env, site)) return null;
  let host: string;
  try {
    host = new URL(c.req.header('origin') ?? '').hostname;
  } catch {
    return null;
  }
  if (!belongsTo(host, site.domain)) return null;
  const settings = await readSettings(c.env.DB, site.id);
  if (!settings.enabled || (await isOwnerVisit(c, site))) return null;
  return { site, settings };
}

/** Must this visitor agree first? An unknown country counts as Europe. */
function needsConsent(c: Context<AppEnv>, rule: ReplaySettings['consent']): boolean {
  if (rule !== 'europe') return rule === 'everyone';
  const cf = (c.req.raw as { cf?: IncomingRequestCfProperties }).cf;
  const country = c.req.header('x-vercel-ip-country') ?? (cf?.country as string | undefined);
  return !country || !/^[A-Z]{2}$/.test(country) || country === 'XX' || EUROPE.has(country);
}

export async function replayConfig(c: Context<AppEnv>) {
  const ok = await recordable(c);
  if (!ok) return c.json({ on: false });
  const { sample, maskText, exclude, consent } = ok.settings;
  return c.json({ on: true, sample, maskText, exclude, wait: needsConsent(c, consent), maxMs: MAX_VISIT_MS });
}

/** Something on the visitor's side can treat gzip as text and drop bytes, which always breaks its first two (1f 8b). */
function isWhole(body: ArrayBuffer): boolean {
  const b = new Uint8Array(body);
  return (b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x5b && b[b.length - 1] === 0x5d); // gzip, or [ … ]
}

/**
 * One piece of a recording: POST /api/replay?w=<site>&s=<session>&p=<page start ms>&n=<sequence>, body = events (gzip or JSON).
 * 409 = the visit isn't known yet, try again. 422 = arrived damaged, send it again as JSON. Any other 4xx = stop recording.
 */
export async function replayUpload(c: Context<AppEnv>) {
  const { s, p, n } = c.req.query();
  if (!isId(s) || !/^\d{13}$/.test(p ?? '') || !/^\d{1,4}$/.test(n ?? '')) return c.body(null, 400);
  if (Number(c.req.header('content-length') ?? 0) > MAX_PART_BYTES) return c.body(null, 413);
  const ok = await recordable(c);
  if (!ok) return c.body(null, 403);
  const body = await c.req.arrayBuffer();
  if (!body.byteLength) return c.body(null, 400);
  if (body.byteLength > MAX_PART_BYTES) return c.body(null, 413);
  if (!isWhole(body)) {
    console.warn(`replay: damaged piece refused for site ${ok.site.id}`);
    return c.body(null, 422);
  }

  const db = c.env.DB;
  const now = Date.now();
  const [visit, day] = await db.batch([
    db.prepare('SELECT visitor_id FROM sessions WHERE site_id = ? AND id = ?').bind(ok.site.id, s),
    db.prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM replays WHERE site_id = ? AND started_at >= ?').bind(ok.site.id, now - (now % DAY)),
  ]);
  const visitorId = (visit.results[0] as { visitor_id: string } | undefined)?.visitor_id;
  if (!visitorId) return c.body(null, 409);
  if ((day.results[0] as { bytes: number }).bytes + body.byteLength > MAX_DAY_BYTES) {
    console.warn(`replay: daily limit reached for site ${ok.site.id}`);
    return c.body(null, 413);
  }

  // Counted before it's stored, in one statement, so pieces arriving together can't pass the limit.
  const row = await db
    .prepare(
      `INSERT INTO replays (site_id, session_id, visitor_id, started_at, last_at, bytes) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (site_id, session_id) DO UPDATE SET bytes = bytes + excluded.bytes, last_at = excluded.last_at
         WHERE bytes + excluded.bytes <= ? AND started_at > ?
       RETURNING started_at`,
    )
    .bind(ok.site.id, s, visitorId, now, now, body.byteLength, MAX_VISIT_BYTES, now - MAX_VISIT_MS - 60_000)
    .first<{ started_at: number }>();
  if (!row) return c.body(null, 413);

  const part = `${p}-${n.padStart(4, '0')}`;
  try {
    await putPart(envOf(c), partKey(ok.site.id, s, part), body);
  } catch (e) {
    console.error(e);
    return c.body(null, 503);
  }
  await db.prepare('INSERT OR IGNORE INTO replay_parts (site_id, session_id, part, at) VALUES (?, ?, ?, ?)').bind(ok.site.id, s, part, now).run();
  if (row.started_at === now) c.executionCtx.waitUntil(forgetOld(db, now).catch((e) => console.error(e)));
  return c.body(null, 202);
}

/** The bucket deletes old recordings by itself; this drops their rows. */
async function forgetOld(db: D1Database, now: number) {
  await db.batch([
    db.prepare('DELETE FROM replay_parts WHERE at < ?').bind(now - KEEP_MS),
    db.prepare('DELETE FROM replays WHERE started_at < ?').bind(now - KEEP_MS),
  ]);
}

// ---- dashboard: watching

export async function listReplays(c: Context<AppEnv>) {
  const visitor = c.req.query('visitor');
  if (!isId(visitor)) return c.json({ error: 'visitor is required' }, 400);
  const { results } = await c.env.DB.prepare(
    'SELECT session_id AS id, started_at, last_at, bytes FROM replays WHERE site_id = ? AND visitor_id = ? AND started_at > ? ORDER BY started_at DESC LIMIT 100',
  )
    .bind(c.get('site').id, visitor, Date.now() - KEEP_MS)
    .all();
  return c.json({ replays: results });
}

async function partsOf(db: D1Database, siteId: string, sessionId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT part FROM replay_parts WHERE site_id = ? AND session_id = ? AND at > ? ORDER BY part')
    .bind(siteId, sessionId, Date.now() - KEEP_MS)
    .all<{ part: string }>();
  return results.map((r) => r.part);
}

export async function replayParts(c: Context<AppEnv>) {
  return c.json({ parts: await partsOf(c.env.DB, c.get('site').id, c.req.param('sid') ?? '') });
}

export async function replayPart(c: Context<AppEnv>) {
  const { sid, part } = c.req.param() as { sid: string; part: string };
  const siteId = c.get('site').id;
  // Only what this site's list holds, so a made-up path never reaches the bucket.
  const known = await c.env.DB.prepare('SELECT 1 FROM replay_parts WHERE site_id = ? AND session_id = ? AND part = ?').bind(siteId, sid, part).first();
  const body = known && storageReady(envOf(c)) ? await getPart(envOf(c), partKey(siteId, sid, part)) : null;
  if (!body) return c.json({ error: 'This recording was deleted.' }, 404);
  return c.body(body, 200, { 'Content-Type': 'application/octet-stream' });
}

/** Deletes recordings from the bucket, then their rows. Without `sessionId`: every recording of the site. */
export async function deleteReplays(env: ReplayEnv, siteId: string, sessionId?: string) {
  const db = env.DB;
  const only = sessionId ? ' AND session_id = ?' : '';
  const args = sessionId ? [siteId, sessionId] : [siteId];
  if (storageReady(env)) {
    const { results } = await db
      .prepare(`SELECT session_id, part FROM replay_parts WHERE site_id = ?${only} LIMIT ${MAX_DELETES}`)
      .bind(...args)
      .all<{ session_id: string; part: string }>();
    const done = await Promise.allSettled(results.map((r) => deletePart(env, partKey(siteId, r.session_id, r.part))));
    for (const d of done) if (d.status === 'rejected') console.error(d.reason);
  }
  await db.batch([
    db.prepare(`DELETE FROM replay_parts WHERE site_id = ?${only}`).bind(...args),
    db.prepare(`DELETE FROM replays WHERE site_id = ?${only}`).bind(...args),
  ]);
}

export async function removeReplay(c: Context<AppEnv>) {
  await deleteReplays(envOf(c), c.get('site').id, c.req.param('sid'));
  return c.json({ ok: true });
}

/** After a site is deleted. */
export async function forgetSiteReplays(env: ReplayEnv, siteId: string) {
  await deleteReplays(env, siteId);
  await env.DB.prepare('DELETE FROM replay_settings WHERE site_id = ?').bind(siteId).run();
}
