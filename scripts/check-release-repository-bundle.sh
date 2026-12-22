#!/usr/bin/env bash
# Fails unless the built server and desktop bundles update from the repository that built them
# (scripts/lib/release-repository.ts). The minifier chooses the quote character, so any is accepted.
set -euo pipefail

repository="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to owner/name}"
for dir in apps/server/dist apps/desktop/dist-electron; do
  if ! grep -rqE "[\"'\`]${repository}[\"'\`]|github\.com/${repository}/releases" "$dir"; then
    echo "::error::$dir does not update from ${repository}."
    exit 1
  fi
done
