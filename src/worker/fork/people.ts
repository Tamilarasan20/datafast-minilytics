import type { Context } from 'hono';
import { BOTS_FILTER, BOTS_SHOWN } from '../../shared/fork/people';
import type { AppEnv } from '../env';

/** A recording at least this long shows someone was there, even if the visit's time was lost (it happens on phones). */
const MIN_RECORDED_MS = 3_000;

/**
 * Visits `s` where something human happened. The rest are likely bots: one page, no time on it, no click or goal.
 * It's a guess: a real person who leaves within a second looks the same. Nothing is deleted or marked in the database.
 */
export const PEOPLE_SQL = `(s.duration > 0 OR s.pageviews > 1 OR s.goals > 0 OR s.last_seen_at > s.started_at
  OR EXISTS (SELECT 1 FROM replays hr WHERE hr.site_id = s.site_id AND hr.session_id = s.id AND hr.last_at - hr.started_at >= ${MIN_RECORDED_MS})
  OR EXISTS (SELECT 1 FROM payments hp WHERE hp.site_id = s.site_id AND hp.visitor_id = s.visitor_id))`;

/** What upstream writes for the filter {"referrer_domain": ""}. The dashboard has no way to set that filter itself. */
const SLOT_FILTER = 'referrer_domain';
const SLOT_SQL = 's.referrer_domain IS NULL';

/**
 * Upstream joins visits into every query as soon as there is a filter. So this is sent on as a filter upstream knows,
 * and the condition it writes for that one is replaced by PEOPLE_SQL on the way to the database.
 */
function peopleDb(db: D1Database, onlyFilter: boolean) {
  let replaced = 0;
  const rewrite = (sql: string) => {
    if (!sql.includes(SLOT_SQL)) return sql;
    replaced++;
    // With filters upstream drops payments that aren't linked to a visit. Bots don't pay, so they must stay in the revenue.
    const loose = onlyFilter ? sql.replace(/(?<!LEFT )JOIN sessions s ON s\.site_id = p\.site_id/g, 'LEFT JOIN sessions s ON s.site_id = p.site_id') : sql;
    return loose.replaceAll(SLOT_SQL, loose === sql ? PEOPLE_SQL : `(s.id IS NULL OR ${PEOPLE_SQL})`);
  };
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => target.prepare(rewrite(sql));
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db: proxy, replaced: () => replaced };
}

/** The request's own filters when likely bots are left out (the default); null when everyone was asked for. */
function otherFilters(raw: string | undefined): Record<string, unknown> | null {
  try {
    const { [BOTS_FILTER]: bots, [SLOT_FILTER]: _, ...rest } = JSON.parse(raw || '{}');
    return bots === BOTS_SHOWN ? null : rest;
  } catch {
    return {}; // upstream reads broken filters as none
  }
}

/** Hands a stats request to upstream (which checks access), leaving out likely bots unless everyone was asked for. */
export const withPeople = (forward: (req: Request, env: AppEnv['Bindings'], ctx: Context['executionCtx']) => Response | Promise<Response>) =>
  async (c: Context<AppEnv>) => {
    const rest = otherFilters(c.req.query('filters'));
    if (!rest) return forward(c.req.raw, c.env, c.executionCtx);
    const url = new URL(c.req.url);
    url.searchParams.set('filters', JSON.stringify({ ...rest, [SLOT_FILTER]: '' }));
    // Upstream's breakdown of visits keeps to linked payments even without filters; only the totals and the customers list don't.
    const allPayments = /\/(overview|customers)$/.test(url.pathname) && !Object.keys(rest).length;
    const people = peopleDb(c.env.DB, allPayments);
    const res = await forward(new Request(url, c.req.raw), { ...c.env, DB: people.db }, c.executionCtx);
    // Better an error than wrong numbers, should upstream ever write that filter differently.
    if (res.ok && !people.replaced()) throw new Error('fork: the real-people filter no longer matches upstream (src/worker/fork/people.ts)');
    return res;
  };
