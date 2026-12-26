#!/usr/bin/env bash
# Runs the shared crypto vectors under the Hermes engine a mobile client ships.
#   hermes-crypto-vectors.sh ref <mobile|mobile-nitro>        print the Hermes source ref
#   hermes-crypto-vectors.sh build <ref> <directory>          build the command-line VM
#   hermes-crypto-vectors.sh run <mobile|mobile-nitro> <vm>   bundle the vectors and run them
# Hermes publishes no VM for these versions, so it is built from source at the ref the installed
# compiler came from. A VM from another ref can reject the bytecode or behave differently.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

case "${1:-}" in
  ref)
    if [[ "$2" == mobile ]]; then
      ref="$(cat "$root/apps/mobile/node_modules/react-native/sdks/.hermesv1version")"
    else
      # Nitro UI's compiler packages carry the commit in their version: 0.0.0-g<commit>.<hash>.
      ref="$(sed -n 's/^  nitro-hermes-linux-x64@0\.0\.0-g\([0-9a-f]\{40\}\).*:$/\1/p' "$root/pnpm-lock.yaml" | sort -u)"
    fi
    if [[ -z "$ref" || "$ref" == *$'\n'* ]]; then
      echo "Expected one Hermes ref for $2, found: '$ref'" >&2
      exit 1
    fi
    echo "$ref"
    ;;
  build)
    ref="$2"
    mkdir -p "$3/src"
    directory="$(cd "$3" && pwd)"
    git -C "$directory/src" init -q
    git -C "$directory/src" fetch -q --depth 1 https://github.com/facebook/hermes.git "$ref"
    git -C "$directory/src" checkout -q FETCH_HEAD
    cmake -S "$directory/src" -B "$directory/build" -G Ninja -DCMAKE_BUILD_TYPE=Release
    cmake --build "$directory/build" --target hermes
    ;;
  run)
    vm="$(cd "$(dirname "$3")" && pwd)/$(basename "$3")"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    if [[ "$2" == mobile ]]; then
      cd "$root/apps/mobile"
      node scripts/bundle-crypto-vectors.cjs "$work/vectors.js"
      # The compiler React Native's release build runs.
      compilers="$(node -p 'const p = require("node:path"); p.dirname(require.resolve("hermes-compiler/package.json", { paths: [p.dirname(require.resolve("react-native/package.json"))] }))')/hermesc"
      platform=linux64-bin
      [[ "$(uname)" == Darwin ]] && platform=osx-bin
      "$compilers/$platform/hermesc" -emit-binary -O -w -out "$work/vectors.hbc" "$work/vectors.js"
    else
      cd "$root/apps/mobile-nitro"
      pnpm exec nitro-ui bundle --release --platform ios \
        --entry ../../packages/shared/src/testing/cryptoVectorsHermes.ts \
        --output "$work/vectors.hbc" --asset-catalog "$work/assets.xcassets"
    fi
    output="$("$vm" -b "$work/vectors.hbc")"
    echo "$output"
    # A bundle that never reached the cases would also exit zero.
    grep -q '^[1-9][0-9]* crypto vectors passed$' <<<"$output"
    ;;
  *)
    echo "usage: $0 ref|build|run ..." >&2
    exit 2
    ;;
esac
