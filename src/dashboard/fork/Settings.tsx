import { useEffect, useState, type ReactNode } from 'react';
import { CRAWLER_PREFILTER } from '../../shared/fork/crawlers';
import { Code } from '../components/Copy';
import { api, type Site } from '../lib/api';
import { Settings as Upstream } from '../pages/Settings';

/** Stands in for pages/Settings (see fork/vite.config.ts): the same page, with this fork's sections under it. */
export function Settings({ siteId }: { siteId: string }) {
  const [site, setSite] = useState<Site | null>(null);
  useEffect(() => {
    api<Site>(`/api/sites/${siteId}`).then(setSite, () => {}); // upstream's part reports the error
  }, [siteId]);
  return (
    <>
      <Upstream siteId={siteId} />
      {site && <ForkSections site={site} origin={window.location.origin} />}
    </>
  );
}

function Section({ title, desc, children }: { title: string; desc: string; children: ReactNode }) {
  return (
    <section className="card p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-stone-500">{desc}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ForkSections({ site, origin }: { site: Site; origin: string }) {
  return (
    <div className="mx-auto -mt-3 max-w-3xl space-y-5 px-4 pb-8 sm:-mt-7 sm:pb-12">
      <Section
        title="AI crawlers"
        desc="See which AI assistants, search crawlers and training bots read your pages. Crawlers don't run JavaScript, so your server reports them with this site's API key."
      >
        <p className="mb-2 text-sm text-stone-600">
          Vercel (any framework): add <code>middleware.ts</code> at the project root, run <code>npm i @vercel/functions</code>, and set{' '}
          <code>MINILYTICS_API_KEY</code> in the project's environment variables.
        </p>
        <Code>{`import { next, waitUntil } from '@vercel/functions';

// Likely crawlers only; Minilytics ignores user agents it doesn't know.
const CRAWLER = ${CRAWLER_PREFILTER.toString()};

export default function middleware(request: Request) {
  const ua = request.headers.get('user-agent') ?? '';
  const key = process.env.MINILYTICS_API_KEY;
  if (key && CRAWLER.test(ua)) {
    const url = new URL(request.url);
    waitUntil(
      fetch('${origin}/api/v1/crawlers', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ua, path: url.pathname + url.search }),
      }).catch(() => {}),
    );
  }
  return next();
}

export const config = {
  // Pages plus robots.txt / sitemap.xml / llms.txt; skip scripts, styles, images and fonts.
  matcher: ['/((?!assets/|.*\\\\.(?:js|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|mp4|webm)$).*)'],
};`}</Code>
        <p className="mb-2 mt-4 text-sm text-stone-600">Any other server:</p>
        <Code>{`curl -X POST ${origin}/api/v1/crawlers \\
  -H "Authorization: Bearer ${site.api_key}" \\
  -H "Content-Type: application/json" \\
  -d '{"ua":"<User-Agent header>","path":"/pricing?via=app"}'`}</Code>
      </Section>

      <Section
        title="AI assistants (MCP)"
        desc="Ask Claude, Cursor or any MCP client about this site's traffic, revenue, funnels and AI crawlers. Read-only; it uses this site's API key."
      >
        <p className="mb-2 text-sm text-stone-600">Claude Code:</p>
        <Code>{`claude mcp add --transport http minilytics ${origin}/api/mcp --header "Authorization: Bearer ${site.api_key}"`}</Code>
        <p className="mb-2 mt-4 text-sm text-stone-600">
          Claude (claude.ai or desktop) → Settings → Connectors → <b>Add custom connector</b>, with this URL. It contains the key, so treat it
          like a password:
        </p>
        <Code>{`${origin}/api/mcp/${site.api_key}`}</Code>
        <p className="mb-2 mt-4 text-sm text-stone-600">Cursor and other clients (mcp.json):</p>
        <Code>{JSON.stringify({ mcpServers: { minilytics: { url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${site.api_key}` } } } }, null, 2)}</Code>
        <p className="mt-3 text-sm text-stone-500">
          Tools: site details, overview, breakdown by any dimension, realtime, customers and attribution, funnels, AI crawlers. Rotating the
          API key disconnects every assistant using it.
        </p>
      </Section>

    </div>
  );
}
