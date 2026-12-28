import { BotAnalytics as Upstream } from '../components/BotAnalytics';
import { useDash } from '../lib/context';
import { CrawlersCard } from './CrawlersCard';

/** Stands in for components/BotAnalytics (see fork/vite.config.ts): the same card, with AI crawlers under it. */
export function BotAnalytics() {
  const { shared } = useDash();
  return (
    <>
      <Upstream />
      {/* Its API needs a login, so public share links don't show it. */}
      {!shared && (
        <div className="mt-6">
          <CrawlersCard />
        </div>
      )}
    </>
  );
}
