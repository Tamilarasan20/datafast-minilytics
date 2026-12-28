import { useEffect, useState, type ReactNode } from 'react';
import { Code } from '../components/Copy';
import { api, type Site } from '../lib/api';
import { Settings as Upstream } from '../pages/Settings';
import { ReplaySettings } from './ReplaySettings';

/** Stands in for pages/Settings (see fork/vite.config.ts): the same page, with session replay and the API-key MCP setup under it. */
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
      <Section title="Session replay" desc="Watch how visitors move through your website. Recordings are deleted after 7 days.">
        <ReplaySettings site={site} origin={origin} />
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
