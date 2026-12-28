#!/usr/bin/env bash
# Fails when the fork has changed a file that belongs to upstream: that is what causes merge conflicts.
set -euo pipefail
cd "$(dirname "$0")/.."
git fetch --quiet --no-tags https://github.com/surendrapandar/minilytics.git main
base=$(git merge-base HEAD FETCH_HEAD)
changed=$(git diff --name-only --no-renames --diff-filter=MDT "$base" HEAD)
if [ -n "$changed" ]; then
  echo "These files belong to upstream and must stay as they are (see FORK.md):"
  echo "$changed"
  exit 1
fi
echo "OK: no upstream file is changed."
