import type { Plugin } from 'vite';

const NAME = 'Tamilarasan';
const X_HANDLE = 'TKtamilarasan2';
const X_URL = `https://x.com/${X_HANDLE}`;
const REPO_URL = 'https://github.com/Tamilarasan20/datafast-minilytics';

type Edit = [find: RegExp, replace: string];

/** What changes in each upstream page while it is built. The files themselves stay as upstream wrote them (see FORK.md). */
const PAGES: Record<string, Edit[]> = {
  '/src/dashboard/pages/Landing.tsx': [
    [/https:\/\/github\.com\/surendrapandar\/minilytics/, REPO_URL],
    [/const SPONSOR_CHECKOUT_URL = [^\n]*\n/, ''],
    [/const SPONSORS = \[[\s\S]*?\n\];\n/, ''],
    [/<a href="#sponsors"[^\n]*<\/a>/, ''],
    [/\{\/\* -+ Founder note[\s\S]*?(?=\{\/\* -+ Pricing)/, ''],
    [/\{\/\* -+ Sponsors[\s\S]*?(?=\{\/\* -+ Final CTA)/, ''],
    [
      /<div className="[^"]*">\s*<span[^>]*>Other products<\/span>[\s\S]*?<\/div>/,
      `<a href="${X_URL}" target="_blank" rel="noopener" className="hover:text-ink">@${X_HANDLE} on X</a>`,
    ],
  ],
  '/src/dashboard/pages/Settings.tsx': [[/https:\/\/github\.com\/surendrapandar\/minilytics/, REPO_URL]],
};

const HTML: Edit[] = [
  [/(<meta name="author" content=")[^"]*/, `$1${NAME}`],
  [/(<meta name="twitter:site" content=")[^"]*/, `$1@${X_HANDLE}`],
  [/(<meta name="twitter:creator" content=")[^"]*/, `$1@${X_HANDLE}`],
  [/("author": \{ "@type": "Person", "name": ")[^"]*(", "url": ")[^"]*/, `$1${NAME}$2${X_URL}`],
  [/("sameAs": \[)[^\]]*/, `$1"${REPO_URL}", "${X_URL}"`],
];

/** Stops the build when upstream rewrote a part, rather than publish its sponsors or the wrong name. */
function apply(text: string, edits: Edit[], file: string) {
  return edits.reduce((out, [find, replace]) => {
    if (!find.test(out)) throw new Error(`fork: ${find} is not in ${file} any more; update fork/owner.ts`);
    return out.replace(find, replace);
  }, text);
}

/** Puts this fork's owner on the site and leaves out upstream's sponsors and author note. */
export function forkOwner(): Plugin {
  const repo = process.cwd().replaceAll('\\', '/');
  return {
    name: 'fork-owner',
    enforce: 'pre',
    transform(code, id) {
      const file = Object.keys(PAGES).find((f) => id === repo + f);
      return file ? { code: apply(code, PAGES[file], file), map: null } : null;
    },
    transformIndexHtml: { order: 'pre', handler: (html) => apply(html, HTML, 'index.html') },
  };
}
