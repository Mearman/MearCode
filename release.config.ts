// MearCode's releases (.github/workflows/mearcode-release.yml), run with the tools locked in packaging/release-tools. A release is a tag and a GitHub release with the Linux and Windows assets, to which mearcode-release-macos.yml adds the macOS ones: nothing is committed back.
const types = [
  { type: "feat", release: "minor", section: "Features" },
  { type: "fix", release: "patch", section: "Bug Fixes" },
  { type: "perf", release: "patch", section: "Performance" },
  { type: "revert", release: "patch", section: "Reverts" },
];

const notice =
  "MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc. The macOS builds are added after the release is published, are signed ad hoc and are not notarised.";

// GitHub refuses a release body over 125,000 characters, and by then the tag is already pushed. The rest is left for what mearcode-release-android.yml adds.
const longestNotes = 120_000;
const cutShort = `\n\nThese notes are cut short to fit GitHub's limit. The version at the top links to every change.\n\n${notice}`;
// A Lodash template, so the check runs on the notes of the release being published. It cuts between lines.
const releaseBodyTemplate = `<%= nextRelease.notes.length <= ${longestNotes} ? nextRelease.notes : nextRelease.notes.slice(0, nextRelease.notes.lastIndexOf("\\n", ${longestNotes - cutShort.length})) + ${JSON.stringify(cutShort)} %>`;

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
        releaseBodyTemplate,
        successComment: false,
        failComment: false,
        failTitle: false,
        releasedLabels: false,
      },
    ],
  ],
};
