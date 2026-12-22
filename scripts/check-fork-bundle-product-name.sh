#!/usr/bin/env bash
# Fails unless the built desktop bundle and web client name the fork's product (scripts/lib/product-name-define.ts) and nothing the server ships still names upstream's.
set -euo pipefail

name="${T3CODE_DESKTOP_PRODUCT_NAME:?set T3CODE_DESKTOP_PRODUCT_NAME to the name the build used}"
for dir in apps/desktop/dist-electron apps/server/dist/client; do
  if ! grep -rqE --include='*.js' --include='*.cjs' --include='*.mjs' "[\"'\`]${name}[\"'\`]" "$dir"; then
    echo "::error::$dir does not name the app ${name}."
    exit 1
  fi
done
node scripts/check-fork-product-name.ts apps/server/dist
