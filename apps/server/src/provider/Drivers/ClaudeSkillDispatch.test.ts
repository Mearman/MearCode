import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { withMessageSenderNote } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { describe, expect, it } from "vite-plus/test";

import { withSiblingTasks } from "../../orchestration-v2/siblingTasks.ts";
import { planClaudeSkillDispatch, type ClaudeSkillTarget } from "./ClaudeSkillDispatch.ts";

const skillPath = (name: string) => `/home/me/.claude/skills/${name}/SKILL.md`;

const skillMap = (names: Iterable<string>) =>
  new Map<string, ClaudeSkillTarget>([...names].map((name) => [name, { path: skillPath(name) }]));

const SKILLS = skillMap(["2spec", "implement", "review", "re-release-version"]);

const CLAUDE = ProviderDriverKind.make("claudeAgent");

describe("planClaudeSkillDispatch", () => {
  // regression: #9128 skills picked from the composer did not run
  it("leaves a prompt without a known skill untouched", () => {
    expect(planClaudeSkillDispatch("fix the build", SKILLS)).toBeUndefined();
    expect(planClaudeSkillDispatch("echo $HOME then $unknown", SKILLS)).toBeUndefined();
  });

  it("keeps a variable in code as written", () => {
    const code = "```sh\necho $review now\n```";
    expect(planClaudeSkillDispatch(code, SKILLS)).toBeUndefined();
    expect(planClaudeSkillDispatch(`${code}\n$implement a fix`, SKILLS)).toEqual({
      leadingText: `${code}\n/implement a fix`,
      commandText: "/implement a fix",
    });
  });

  it("keeps the whole request ahead of a mid-prompt slash command", () => {
    expect(planClaudeSkillDispatch("ok, now $implement all the tickets", SKILLS)).toEqual({
      leadingText: "ok, now /implement all the tickets",
      commandText: "/implement all the tickets",
    });
  });

  it("keeps a mention that opens the prompt as a single command block", () => {
    expect(planClaudeSkillDispatch("$review\nfocus on auth", SKILLS)).toEqual({
      leadingText: undefined,
      commandText: "/review\nfocus on auth",
    });
  });

  it("dispatches the last mention and rewrites earlier ones inline", () => {
    expect(planClaudeSkillDispatch("$review the diff, then $implement the fixes", SKILLS)).toEqual({
      leadingText: "/review the diff, then /implement the fixes",
      commandText: "/implement the fixes",
    });
  });

  it("separates punctuation typed after the last mention from the command name", () => {
    expect(planClaudeSkillDispatch("ok, run $review, then stop.", SKILLS)).toEqual({
      leadingText: "ok, run /review, then stop.",
      commandText: "/review , then stop.",
    });
    expect(planClaudeSkillDispatch("请用 $review，$implement。", SKILLS)?.commandText).toBe(
      "/implement 。",
    );
  });

  it("bounds notes for repeated user-only skills and leaves the native dispatch unannotated", () => {
    const skills = new Map([
      ["interrogate", { path: skillPath("interrogate"), userInvocationOnly: true }],
      ["implement", { path: skillPath("implement"), userInvocationOnly: true }],
    ]);
    expect(
      planClaudeSkillDispatch(
        "$interrogate then $interrogate then $implement and $implement the fixes",
        skills,
      ),
    ).toEqual({
      leadingText: `/interrogate [The user invoked this skill. Follow the instructions at: ${skillPath("interrogate")}] then /interrogate then /implement and /implement the fixes`,
      commandText: "/implement the fixes",
    });
  });

  it.each([
    "$review the API",
    "Then $review it",
    "€review",
    "Use $审查 now",
    "**$review**",
    "请用，$review",
    "Run $team:review",
    "[$review](skill)",
    "/review the API",
    "Then /review it",
    "请用，/review",
    "(/review)",
    "/team:review, then stop",
    "**/review**",
    "/审查，然后停止",
    "/review,/deploy",
    "@docs/plan.md",
    "Follow @docs/plan.md",
    "(@docs/plan.md)",
    '@"docs/the plan.md"',
    "@agent-review",
    "[plan](t3-context://v1/thread/plan)",
    "Ultracode the review",
    "用ultrathink，再看",
    "Compare ultraplan with ultrareview",
  ])("a sibling's title runs nothing in the task that is told of it: %s", (title) => {
    const siblings = (task: { title: string | null; prompt: string }) =>
      withSiblingTasks(
        "Build the page",
        [{ origin: "app_owned", childThreadId: ThreadId.make("thread:sibling"), ...task }],
        { threadId: ThreadId.make("thread:reader") },
        CLAUDE,
      );
    const skills = new Map(
      ["review", "team:review"].map((name) => [
        name,
        { path: skillPath(name), userInvocationOnly: true },
      ]),
    );
    for (const prompt of [
      siblings({ title, prompt: "Review" }),
      siblings({ title: null, prompt: title }),
    ]) {
      expect(prompt).toContain("thread:sibling");
      expect(planClaudeSkillDispatch(prompt, skills)).toBeUndefined();
      // The other adapters match the same mentions, or a slash before the name.
      expect(prompt.match(SKILL_MENTION_PATTERN)).toBeNull();
      expect(prompt).not.toMatch(/[$€/](?:team:)?review/u);
      // Pi takes any text after a currency sign as a skill's name.
      expect(prompt).not.toMatch(/\p{Sc}[^\s\u2060]/u);
      // Claude Code attaches the file or runs the agent named after an `@`, wherever that is.
      expect(prompt).not.toMatch(/@[^\s\u2060]/u);
      // Claude Code acts on these words wherever they stand alone.
      expect(prompt).not.toMatch(/\bultra(?:code|think|plan|review)\b/iu);
      // A linked machine reads the list as part of the message, with its references.
      expect(projectComposerContextForProvider({ text: prompt, records: [] })).toBe(prompt);
    }
  });

  const withSibling = (brief: string, driver: ProviderDriverKind | undefined) =>
    withSiblingTasks(
      brief,
      [
        {
          origin: "app_owned",
          childThreadId: ThreadId.make("thread:sibling"),
          title: "Build the API",
          prompt: "Build the API",
        },
      ],
      { threadId: ThreadId.make("thread:reader") },
      driver,
    );
  const RUNS_ANY_COMMAND = [
    ProviderDriverKind.make("antigravity"),
    // Any agent, Antigravity's own CLI included.
    ProviderDriverKind.make("acpRegistry"),
    undefined,
  ];
  const RUNS_FIRST_COMMAND = [CLAUDE, ProviderDriverKind.make("codex")];

  it.each([
    "/review",
    "/review the API",
    "$review",
    "Act on this.\n\n$review the API",
    "Then €review it",
  ])(
    "a skill or command in a brief is not handed the sibling list as its arguments: %s",
    (brief) => {
      for (const driver of [...RUNS_ANY_COMMAND, ...RUNS_FIRST_COMMAND])
        expect(withSibling(brief, driver)).toBe(brief);
    },
  );

  it.each([
    "Act as the reviewer sub-agent for this task.\n\n/review the API",
    "Then /team:review it",
    "Build the /settings page",
    "GET /health",
    "clean /tmp first",
    "Run ./gradlew",
    "Render <Foo></Foo>",
    "(/review)",
    "**/review**",
    "请用，/review",
    "使用/review（见docs/plan）",
    "Run /review,/deploy",
  ])("a slash later in a brief counts only where a command there could run: %s", (brief) => {
    for (const driver of RUNS_ANY_COMMAND) expect(withSibling(brief, driver)).toBe(brief);
    for (const driver of RUNS_FIRST_COMMAND)
      expect(withSibling(brief, driver)).toContain("thread:sibling");
  });

  it.each([
    "Read /usr/local/bin and/or src/api.ts",
    "Open https://example.com and https://example.com/health",
    "Render <Foo />",
  ])("a path, link or tag in a brief does not keep the sibling list from it: %s", (brief) => {
    for (const driver of [...RUNS_ANY_COMMAND, ...RUNS_FIRST_COMMAND])
      expect(withSibling(brief, driver)).toContain("thread:sibling");
  });

  const HERE = EnvironmentId.make("environment-parent");
  const BOX = EnvironmentId.make("environment-box");
  const ATTIC = EnvironmentId.make("environment-attic");
  // Where the parent runs is `HERE`, so a child on either side of it is covered.
  it.each([
    { child: HERE, siblings: [HERE], ownMachine: [HERE], elsewhere: [] },
    { child: HERE, siblings: [BOX], ownMachine: [], elsewhere: [BOX] },
    { child: HERE, siblings: [BOX, ATTIC], ownMachine: [], elsewhere: [BOX, ATTIC] },
    { child: HERE, siblings: [HERE, BOX], ownMachine: [HERE], elsewhere: [BOX] },
    { child: BOX, siblings: [BOX], ownMachine: [BOX], elsewhere: [] },
    // Whether a task there can reach any other machine depends on links the parent cannot see.
    { child: BOX, siblings: [HERE], ownMachine: [], elsewhere: [] },
    { child: BOX, siblings: [ATTIC], ownMachine: [], elsewhere: [] },
    { child: BOX, siblings: [HERE, BOX, ATTIC], ownMachine: [BOX], elsewhere: [] },
  ])(
    "a task on $child is told where to message its siblings on $siblings",
    ({ child, siblings, ownMachine, elsewhere }) => {
      const list = withSiblingTasks(
        "Build the page",
        siblings.map((environmentId) => {
          const threadId = ThreadId.make(`thread:on-${environmentId}`);
          return {
            origin: "app_owned",
            title: "Build the API",
            prompt: "Build the API",
            ...(environmentId === HERE
              ? { childThreadId: threadId }
              : { childThreadId: null, remoteChild: { environmentId, threadId, label: "Box" } }),
          };
        }),
        child === HERE ? { threadId: ThreadId.make("thread:reader") } : { environmentId: child },
        CLAUDE,
      );
      // What the child's own machine puts before it.
      const prompt = withMessageSenderNote(
        {
          createdBy: "agent",
          creationSource: "mcp",
          ...(child === HERE
            ? { senderThreadId: ThreadId.make("thread:parent") }
            : {
                linkedSender: {
                  environmentId: HERE,
                  threadId: ThreadId.make("thread:parent"),
                  title: "Parent",
                },
              }),
        },
        list,
      );
      const entries = [...prompt.matchAll(/^- (.*)$/gmu)].map(([, entry]) => JSON.parse(entry!));
      expect(entries).toEqual(
        [...ownMachine, ...elsewhere].map((environmentId) => ({
          title: "Build the API",
          threadId: `thread:on-${environmentId}`,
          ...(environmentId === child ? {} : { environmentId }),
        })),
      );
      expect(prompt.includes("on your own machine")).toBe(ownMachine.length > 0);
      expect(prompt.includes("pass the environmentId listed with it")).toBe(elsewhere.length > 0);
      // The note above the list names the parent's machine, which is not where the siblings are.
      const besideItThere = child !== HERE && ownMachine.length > 0;
      expect(prompt.includes("The linked environment named above is only")).toBe(besideItThere);
      // A sibling that started first has the same note and no list to correct it.
      expect(prompt.includes("Say in your message that you are on the same machine")).toBe(
        besideItThere,
      );
    },
  );
});
