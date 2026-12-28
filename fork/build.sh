#!/usr/bin/env bash
# Checks and builds the fork. Touches nothing outside this folder, so it's safe to run any time.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run typecheck
npm test
npx vite build -c fork/vite.config.ts
node fork/wrangler-config.mjs
npx wrangler deploy -c wrangler.fork.jsonc --dry-run --outdir .wrangler/dry-run
