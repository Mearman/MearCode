// MearCode's releases (.github/workflows/mearcode-release.yml), run with the tools locked in packaging/release-tools. A release is a tag and a GitHub release with the Linux and Windows assets, to which mearcode-release-macos.yml adds the macOS ones: nothing is committed back.
const types = [
  { type: "feat", release: "minor", section: "Features" },
  { type: "fix", release: "patch", section: "Bug Fixes" },
  { type: "perf", release: "patch", section: "Performance" },
  { type: "revert", release: "patch", section: "Reverts" },
];

const notice =
  "MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc. The macOS builds are added after the release is published, are signed ad hoc and are not notarised.";

// GitHub refuses a release body longer than this, and by then the tag is pushed. An upstream merge can pass it.
const bodyLimit = 125_000;
const shortenedEnding = `\n\nThis list is cut short because GitHub limits its length. The version at the top links to every commit.\n\n${notice}\n`;

export default {
  // mearcode-release.yml passes its own release branch when it publishes.
  branches: ["main"],
  plugins: [
    [
      "@semantic-release/commit-analyzer",
      {
        preset: "conventionalcommits",
        releaseRules: [
          { breaking: true, release: "major" },
          ...types.map(({ type, release }) => ({ type, release })),
        ],
      },
    ],
    [
      "@semantic-release/release-notes-generator",
      {
        preset: "conventionalcommits",
        presetConfig: { types: types.map(({ type, section }) => ({ type, section })) },
      },
    ],
    [
      "@semantic-release/exec",
      {
        // The assets are built before this runs, so their version must be the one released.
        verifyReleaseCmd:
          'if [ -n "$EXPECTED_VERSION" ] && [ "$EXPECTED_VERSION" != "${nextRelease.version}" ]; then echo "The assets are $EXPECTED_VERSION, not ${nextRelease.version}." >&2; exit 1; fi; if [ -n "$RELEASE_VERSION_FILE" ]; then echo "${nextRelease.version}" > "$RELEASE_VERSION_FILE"; fi',
        generateNotesCmd: `echo "${notice}"`,
      },
    ],
    [
      "@semantic-release/github",
      {
        assets: ["release-assets/*"],
        releaseBodyTemplate: `<%= nextRelease.notes.length <= ${bodyLimit} ? nextRelease.notes : nextRelease.notes.slice(0, nextRelease.notes.lastIndexOf("\\n", ${bodyLimit - shortenedEnding.length})) + ${JSON.stringify(shortenedEnding)} %>`,
        successComment: false,
        failComment: false,
        failTitle: false,
        releasedLabels: false,
      },
    ],
  ],
};
