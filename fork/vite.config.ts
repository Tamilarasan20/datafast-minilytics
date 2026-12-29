import { existsSync } from 'node:fs';
import { mergeConfig, type Plugin } from 'vite';
import upstream from '../vite.config';
import { forkOwner } from './owner';

/**
 * Upstream's build, with the components below replaced by the wrappers in src/dashboard/fork, so upstream's own files
 * never have to be edited. The wrappers themselves still get the originals.
 */
const SWAPS = {
  '/src/dashboard/pages/Settings.tsx': '/src/dashboard/fork/Settings.tsx',
  '/src/dashboard/components/VisitorModal.tsx': '/src/dashboard/fork/VisitorModal.tsx',
  '/src/dashboard/components/BotAnalytics.tsx': '/src/dashboard/fork/BotAnalytics.tsx',
  '/src/dashboard/components/Toolbar.tsx': '/src/dashboard/fork/Toolbar.tsx',
};

function forkSwaps(): Plugin {
  const repo = process.cwd().replaceAll('\\', '/');
  const used = new Set<string>();
  return {
    name: 'fork-swaps',
    enforce: 'pre',
    buildStart() {
      for (const f of Object.keys(SWAPS)) if (!existsSync(repo + f)) this.error(`fork: upstream moved ${f}; update SWAPS in fork/vite.config.ts`);
    },
    async resolveId(source, importer, options) {
      if (!importer || importer.includes('/src/dashboard/fork/')) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      const from = r && Object.keys(SWAPS).find((f) => r.id === repo + f);
      if (!from) return null;
      used.add(from);
      return repo + SWAPS[from as keyof typeof SWAPS];
    },
    // Stop the build rather than publish a dashboard that quietly lost a feature.
    generateBundle() {
      for (const f of Object.keys(SWAPS)) if (!used.has(f)) this.error(`fork: nothing imports ${f} any more; update SWAPS in fork/vite.config.ts`);
    },
  };
}

export default mergeConfig(upstream, { plugins: [forkSwaps(), forkOwner()] });
