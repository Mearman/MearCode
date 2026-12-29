import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, part, plural } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";

/** `runId` is the run the user saw, so a confirmation left open cannot hit a newer one. */
export async function forceStopThread(
  { environmentId, threadId }: ScopedThreadRef,
  runId: RunId | null,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.forceStopThread,
    { environmentId, input: runId === null ? { threadId } : { threadId, runId } },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    if (!isAtomCommandInterrupted(result)) {
      alert(m(msg("Could not force stop the agent")), "");
    }
    return;
  }
  const others = result.value.sharedWithThreadIds.length;
  if (result.value.outcome === "releasing") {
    alert(m(msg("Turn stopped; the agent is still shutting down")), "");
  }
  if (result.value.outcome === "shared") {
    alert(
      m(msg("Turn stopped; the agent process kept running")),
      m(
        msg`${plural(
          { count: others },
          {
            "=0": "It is shared with other working threads. Stop those to free it.",
            one: part`It is shared with ${{ count: others }} working thread. Stop that thread to free it.`,
            other: part`It is shared with ${{ count: others }} working threads. Stop those to free it.`,
          },
        )}`,
      ),
    );
  }
}
