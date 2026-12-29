#!/usr/bin/env bash
# Rewrites the Homebrew tap and Scoop bucket on main from the published releases, in a checkout of
# main that the workflow made for this. Needs git, gh, node and GITHUB_REPOSITORY.
#
# Several runs can do this at once. Each attempt reads the releases only after fetching main, so
# what it writes is never older than what main holds, and a push that lost the race starts again.
set -euo pipefail

# In a function, so bash has read all of this before the reset replaces the file.
main() {
  local releases attempt
  releases="$(mktemp)"
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  for attempt in 1 2 3 4 5; do
    git fetch --quiet --depth=1 origin main
    git reset --quiet --hard FETCH_HEAD
    gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[] | @json' > "$releases"
    node scripts/mearcode-package-manifests.ts --repository "$GITHUB_REPOSITORY" --releases "$releases"
    git add Formula Casks bucket
    if git diff --cached --quiet; then
      echo "::notice::The manifests already describe the newest files."
      return
    fi
    git commit --quiet -m "chore: update the package manifests"
    if git push --quiet origin HEAD:main; then
      git show --stat --format=%s HEAD
      return
    fi
    echo "main moved on before attempt $attempt pushed."
  done
  echo "::error::main kept moving, so the manifests were not pushed. Re-run this job."
  return 1
}

main
exit
