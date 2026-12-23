#!/usr/bin/env bash
# Fails unless the built server and desktop bundles carry the T3 Connect config the build was given.
set -euo pipefail

key="${T3CODE_CLERK_PUBLISHABLE_KEY:?set T3CODE_CLERK_PUBLISHABLE_KEY to the key the build used}"
relay="${T3CODE_RELAY_URL:?set T3CODE_RELAY_URL to the relay the build used}"
for dir in apps/server/dist apps/desktop/dist-electron; do
  for value in "$key" "$relay"; do
    if ! grep -rqF -- "$value" "$dir"; then
      echo "::error::$dir was built without T3 Connect."
      exit 1
    fi
  done
done
