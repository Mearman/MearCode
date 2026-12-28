import type * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";

import type { RpcSession } from "./session.ts";

type Supervisor = EnvironmentSupervisor.EnvironmentSupervisor["Service"];

interface OpenThread {
  session: RpcSession | undefined;
  stage: "preparing" | "awaiting-config" | "asked";
}

interface LoadOrder {
  readonly openThreads: Set<OpenThread>;
  readonly waiting: Set<() => void>;
}

// One order per connection, so no machine ever waits for another.
const orders = new WeakMap<Supervisor, LoadOrder>();

const orderOf = (supervisor: Supervisor): LoadOrder => {
  let order = orders.get(supervisor);
  if (order === undefined) {
    order = { openThreads: new Set(), waiting: new Set() };
    orders.set(supervisor, order);
  }
  return order;
};

/** Subscriptions that wait for no thread: threads themselves, the config, and what a person just opened. */
const UNORDERED: ReadonlySet<string> = new Set([
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  WS_METHODS.peerLinksSubscribeThread,
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.providerAuthSubscribe,
  WS_METHODS.providerInstallSubscribe,
  WS_METHODS.terminalAttach,
  WS_METHODS.terminalObserve,
]);

/**
 * Waits until every open thread of this environment has been asked for on `session`. The thread
 * list does not wait for a thread that itself waits for the server's config, since that would
 * cost the list a round trip.
 */
export const awaitLoadTurn = (supervisor: Supervisor, session: RpcSession, tag: string) =>
  Effect.suspend(() => {
    if (UNORDERED.has(tag)) return Effect.void;
    const { openThreads, waiting } = orderOf(supervisor);
    const isList = tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell;
    const isTurn = () =>
      [...openThreads].every(
        (thread) =>
          thread.session === session &&
          (thread.stage === "asked" || (isList && thread.stage === "awaiting-config")),
      );
    if (isTurn()) return Effect.void;
    return Effect.callback<void>((resume) => {
      const check = () => {
        if (!isTurn()) return;
        waiting.delete(check);
        // Resuming runs this fiber inside the thread's, before the thread's request is written.
        resume(Effect.yieldNowWith(1));
      };
      waiting.add(check);
      return Effect.sync(() => {
        waiting.delete(check);
      });
    });
  });

/**
 * An open thread's place ahead of everything else its environment is asked for. It holds the rest
 * back from the moment it is made, so make it before loading the saved copy, and call `leave`
 * whenever the thread stops following the environment's sessions: until then the rest waits for
 * it on every new one.
 */
export const makeOpenThreadTurn = (supervisor: Supervisor) => {
  const { openThreads, waiting } = orderOf(supervisor);
  const thread: OpenThread = { session: undefined, stage: "preparing" };
  const notify = () => {
    for (const check of waiting) check();
  };
  openThreads.add(thread);
  return {
    /** A repeated attempt on a session that was already asked holds nothing back again. */
    begin: (session: RpcSession) => {
      if (thread.session !== session) {
        thread.session = session;
        thread.stage = "preparing";
      }
      openThreads.add(thread);
    },
    awaitConfig: () => {
      if (thread.stage === "preparing") thread.stage = "awaiting-config";
      notify();
    },
    asked: () => {
      thread.stage = "asked";
      notify();
    },
    leave: () => {
      openThreads.delete(thread);
      notify();
    },
  };
};
