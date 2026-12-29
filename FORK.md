# This fork

A copy of [surendrapandar/minilytics](https://github.com/surendrapandar/minilytics) with AI crawler stats, a REST stats
API and an MCP server that uses the site API key.

## How it stays up to date

Every day `.github/workflows/sync-upstream.yml` merges new upstream commits into `main`, runs the types, tests and build,
and deploys to Cloudflare. If anything fails, `main` and the live site don't change and the run shows as failed under Actions.

## Two rules that keep merge conflicts away

1. **Never edit an upstream file.** This fork's code lives only in files upstream doesn't have:

   | Where | What |
   |---|---|
   | `src/worker/fork/` | The Worker entry (`index.ts`): the fork's routes, then upstream's app |
   | `src/dashboard/fork/` | Wrappers around upstream's components, swapped in by `fork/vite.config.ts` |
   | `src/shared/fork/`, `test/fork/` | Shared code and tests |
   | `migrations/0006_crawlers.sql` | The `crawler_hits` table (already applied: don't rename it) |
   | `fork/` | Build, Cloudflare config (with the database id) and the check for this rule |

   The sponsors, the original author's note and his links are left out of the built site by `fork/owner.ts`, and GitHub shows
   `.github/README.md` instead of upstream's README. If upstream rewrites those parts, the build stops until `owner.ts` is updated.

   `fork/check-clean.sh` runs on every PR and fails if an upstream file was changed.

2. **Merge PRs that contain upstream commits with "Create a merge commit"**, never squash or rebase. Squashing loses the link
   to upstream's history, and the same changes conflict again next time.

`npm run deploy` is upstream's and would publish without the fork's features. Push to `main`, or run the Deploy workflow.

## AI crawlers (AI visibility)

The dashboard shows crawlers with upstream's **Bot analytics** card (`/api/v1/bots`). This fork's older card did the same and
was removed, but its data is still collected and kept in `crawler_hits`, with history from before upstream had the feature.
It's available from the MCP tool `get_ai_crawlers` and `GET /api/sites/:id/crawlers` (signed in). The card itself is in git
history: `src/dashboard/fork/CrawlersCard.tsx`. The user agents it knows are in `src/shared/fork/crawlers.ts`.

Crawlers don't run JavaScript, so the tracker can't see them: your server reports them with the site's API key.
To report a hit:

```bash
curl -X POST https://YOUR-HOST/api/v1/crawlers -H "Authorization: Bearer ml_..." -H "Content-Type: application/json" \
  -d '{"ua":"<User-Agent header>","path":"/pricing?via=app"}'
```

Unknown user agents are ignored, and up to 100 hits can be sent at once as `{"hits":[{"ua","path","ts"}]}`. Counts are
what each request *claims* to be (user agents aren't verified against the companies' IP ranges), and Google answers
in Gemini mostly fetch as the regular Googlebot, so Gemini's "AI answers" count is partial.

## Real people

The dashboard leaves out likely bots unless the **Real people** switch in its toolbar is turned off: visits with one page, 0 seconds, no click or
goal, no recording of 3 seconds or more and no payment. It's a guess (someone who leaves within a second looks the same), so
nothing is deleted. It covers the chart, the cards, goals, funnels, users and journey. "Online", the
live map, the websites page, the stats API and MCP still count everyone. The rule is in `src/worker/fork/people.ts`.

## Session replay

Off by default. Settings → Session replay turns it on per site; recordings appear in a visitor's profile (never on shared dashboards).

- `public/js/replay.js` is the recorder. It loads rrweb (`public/js/rrweb-*.js`, MIT, copied from npm 2.4.2) only when it may record.
- What visitors type is always hidden, and page text is too unless the setting is changed. `data-ml-block` hides a whole element.
- Limits: 5 MB and 30 minutes per visit, 500 MB per site and day, 7 days kept (`src/worker/fork/replay.ts`).
- `migrations/0100_fork_replay.sql` holds the settings and the list of recordings.

Recordings are stored in an R2 bucket of a separate Cloudflare account, so the Worker uses R2's S3 API instead of a binding:

1. In that account, create a private bucket with a lifecycle rule that deletes objects after 7 days.
2. Create an R2 API token with **Object Read & Write** on that bucket only.
3. Add three secrets to the `minilytics` Worker: `REPLAY_S3_URL` (`https://<account id>.r2.cloudflarestorage.com/<bucket>`),
   `REPLAY_S3_KEY_ID` and `REPLAY_S3_SECRET`. Until they are there, replay can't be turned on.

## Ask an AI assistant (MCP)

Every site has a read-only [MCP](https://modelcontextprotocol.io) server at `https://YOUR-HOST/api/mcp`, authenticated with
the site's API key, so Claude, Cursor and other MCP clients can answer questions like "which sources made money this month?"
or "is ChatGPT reading our pricing page?". the end of Settings → AI assistants (MCP) has copy-paste setup:

```bash
claude mcp add --transport http minilytics https://YOUR-HOST/api/mcp --header "Authorization: Bearer ml_..."
```

Clients that can't send headers (e.g. a claude.ai custom connector) can use `https://YOUR-HOST/api/mcp/ml_...`; that URL
contains the key, so keep it private.

| Tool | What it returns |
|---|---|
| `get_site` | Name, domain, timezone, currency |
| `get_overview` | Visitors, revenue, conversion… vs the previous period, plus a time series |
| `get_breakdown` | Top channels, sources, campaigns, pages, countries, devices, goals, outbound links… with revenue |
| `get_realtime` | Who is on the site now and the last 30 minutes of activity |
| `get_customers` | Payments with what brought each buyer |
| `list_funnels` / `get_funnel` | Saved or ad-hoc funnels with step conversion |
| `get_ai_crawlers` | AI answers / indexing / training crawler hits by crawler or page |

All tools take an optional `period` (`today`, `7d`, `30d`, `90d`, `12m`, `all`, or `custom` with `from`/`to`) and, where it
makes sense, `filters` such as `{"channel":"AI"}`. Amounts are in major units of the site currency.
