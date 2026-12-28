import * as HostProcess from "@t3tools/shared/HostProcess";
import { PRODUCT_IDENTITY } from "@t3tools/shared/productIdentity";
import { PRODUCT_NAME, UPSTREAM_PRODUCT_NAME } from "@t3tools/shared/productName";
import { upstreamHome } from "@t3tools/shared/upstreamHome";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { type HomeImportReport, importHome } from "../homeImport/HomeImport.ts";
import { expandHomePath, resolveBaseDir } from "../os-jank.ts";
import { baseDirFlag } from "./serverFlags.ts";

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

/** What `importHome` did, as lines for a terminal. */
function formatHomeImportReport(report: HomeImportReport): ReadonlyArray<string> {
  const left = [
    [report.closedRuns, plural(report.closedRuns, "running turn")],
    [report.queuedMessages, plural(report.queuedMessages, "queued message")],
    [report.scheduledTasks, plural(report.scheduledTasks, "scheduled task")],
    [report.workflowRuns, plural(report.workflowRuns, "workflow run")],
    [
      report.pullRequestWatches,
      plural(report.pullRequestWatches, "pull request watch", "pull request watches"),
    ],
    [report.guestShares, plural(report.guestShares, "guest link")],
    [report.linkedEnvironments, plural(report.linkedEnvironments, "linked environment")],
    [report.worktrees, plural(report.worktrees, "thread worktree")],
    [report.deletedThreads, plural(report.deletedThreads, "deleted thread")],
  ] as const;
  const leftBehind = left.flatMap(([count, text]) => (count > 0 ? [text] : []));
  return [
    `Imported ${report.sourceHome} into ${report.destinationHome}:`,
    `  ${plural(report.projects, "project")}, ${plural(report.threads, "thread")}, ${plural(report.messages, "message")}`,
    `  ${plural(report.attachments, "attachment file")}, ${plural(report.themes, "theme file")}, ${plural(report.secrets, "saved credential")}, settings and shortcuts`,
    "",
    `Left with ${UPSTREAM_PRODUCT_NAME}, which keeps its own copy of everything:`,
    ...(leftBehind.length > 0 ? [`  ${leftBehind.join(", ")}`] : []),
    `  paired devices, sign-ins, remote access and ${plural(report.otherSecrets, "secret")} of its server`,
    ...(report.detachedProjects.length === 0
      ? []
      : [
          "",
          `These projects are inside ${UPSTREAM_PRODUCT_NAME}'s data, so their threads are here but their folders are not:`,
          ...report.detachedProjects.map(({ title, from }) => `  ${title} (${from})`),
        ]),
    ...(report.droppedSettings.length === 0
      ? []
      : [
          "",
          `Settings left out because they use ${UPSTREAM_PRODUCT_NAME}'s data folder:`,
          ...report.droppedSettings.map((name) => `  ${name}`),
        ]),
    ...(report.invalidSettings.length === 0
      ? []
      : [
          "",
          "Settings that are not valid, copied but not used until you correct them in settings.json:",
          ...report.invalidSettings.map((name) => `  ${name}`),
        ]),
    ...(report.missingAttachments === 0
      ? []
      : ["", `${plural(report.missingAttachments, "attachment")} had no file to copy.`]),
    ...(report.unreadableRows === 0
      ? []
      : [
          "",
          `${plural(report.unreadableRows, "damaged record")} could not be read and was left out.`,
        ]),
    ...(report.skippedFiles.length === 0
      ? []
      : ["", "Files left out:", ...report.skippedFiles.map((file) => `  ${file}`)]),
    "",
    `Imported threads are read-only. Fork one to continue it in ${PRODUCT_NAME}.`,
    "Agent sessions started outside this data folder cannot be imported or deleted from it.",
    "Automatic settling, cleanup, pulling, resuming, provider updates, workflows and guest links are off until you turn them on in Settings.",
    `Start ${PRODUCT_NAME} with \`${PRODUCT_IDENTITY.command}\`.`,
  ];
}

export const importCommand = Command.make("import", {
  baseDir: baseDirFlag,
  from: Flag.String("from").pipe(
    Flag.withDescription(
      `The ${UPSTREAM_PRODUCT_NAME} data folder to copy. Defaults to .t3 in your home folder.`,
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    `Copy ${UPSTREAM_PRODUCT_NAME}'s projects, threads and settings into this data folder to read them here. ${UPSTREAM_PRODUCT_NAME} keeps its own and may stay open.`,
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const configured = yield* Config.String("T3CODE_HOME").pipe(Config.option);
      const destinationHome = yield* resolveBaseDir(
        Option.getOrUndefined(Option.orElse(flags.baseDir, () => configured)),
      );
      const sourceHome = Option.isSome(flags.from)
        ? path.resolve(yield* expandHomePath(flags.from.value.trim()))
        : upstreamHome(yield* HostProcess.HomeDirectory);
      yield* Console.log(`Copying ${sourceHome}. It is only read.`);
      const report = yield* importHome({ sourceHome, destinationHome });
      yield* Console.log(formatHomeImportReport(report).join("\n"));
    }),
  ),
);
