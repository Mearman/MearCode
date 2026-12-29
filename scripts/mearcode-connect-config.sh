#!/usr/bin/env bash
# Prints T3 Connect's public identifiers as workflow outputs, from the .env.example on stdin that
# publishes them for source builds.
set -euo pipefail

example="$(cat)"
for name in CLERK_PUBLISHABLE_KEY CLERK_JWT_TEMPLATE CLERK_CLI_OAUTH_CLIENT_ID RELAY_URL; do
  value="$(sed -n "s|^T3CODE_$name=||p" <<< "$example")"
  if [[ -z "$value" ]]; then
    echo "::error::.env.example has no T3CODE_$name." >&2
    exit 1
  fi
  echo "${name,,}=$value"
done
