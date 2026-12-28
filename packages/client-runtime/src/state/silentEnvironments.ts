import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";

/** How long a connected machine may take over its thread list before views go on without it. */
export const SILENT_ENVIRONMENT_GRACE_MS = 4_000;

/**
 * A timer this late means that the app was suspended while it ran. The list's own time moves on
 * only once the resume is reported, which can be after the timer.
 */
const SUSPENDED_AFTER_MS = 1_000;

const NONE_SILENT: ReadonlySet<EnvironmentId> = new Set();

/**
 * Tells machines that are slow to send their thread list from ones that views stop waiting for.
 * The grace time counts from when a machine connected or its list stopped being live, whichever is
 * later, and not from the first read here. A live list is asked for again on the same connection,
 * as when a window is shown again. An app that was suspended meanwhile starts the time again.
 */
export function createSilentEnvironmentAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
}) {
  /** Since when a connected machine has owed a live list; null for any other. */
  const owesSinceAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): number | null => {
      const shell = get(input.shellStateValueAtom(environmentId));
      if (shell.status === "live" || shell.owesListSince === undefined) return null;
      const connection = Option.getOrNull(
        AsyncResult.value(get(input.connectionStateAtom(environmentId))),
      );
      if (connection?.phase !== "connected") return null;
      const connectedAt = connection.routeHealth?.lastConnected?.at;
      return connectedAt == null ? null : Math.max(connectedAt, shell.owesListSince);
    }),
  );
  const overdueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): boolean => {
      const since = get(owesSinceAtom(environmentId));
      if (since === null) return false;
      // oxlint-disable-next-line effecttsgo/global-date -- An atom's own timer, outside an Effect runtime.
      const left = since + SILENT_ENVIRONMENT_GRACE_MS - Date.now();
      if (left <= 0) return true;
      let timer: ReturnType<typeof setTimeout>;
      const wait = (millis: number) => {
        // oxlint-disable-next-line effecttsgo/global-date -- As above.
        const dueAt = Date.now() + millis;
        // oxlint-disable-next-line effecttsgo/global-timers -- As above.
        timer = setTimeout(() => {
          // oxlint-disable-next-line effecttsgo/global-date -- As above.
          if (Date.now() - dueAt >= SUSPENDED_AFTER_MS) wait(SILENT_ENVIRONMENT_GRACE_MS);
          else get.setSelf(true);
        }, millis);
      };
      wait(left);
      get.addFinalizer(() => clearTimeout(timer));
      return false;
    }),
  );
  /**
   * Machines that are connected and overdue with their list, as long as any machine's list is
   * held, live or saved, their own included: with none there is nothing to go on with. A view that
   * waits for every machine leaves these out, and must not conclude from them that something does
   * not exist. One leaves the set as its live list arrives.
   */
  const silentEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
    const environmentIds = [...enabledEnvironmentIds(get(input.catalogValueAtom))];
    const silent = new Set(environmentIds.filter((id) => get(overdueAtom(id))));
    const holdsList = environmentIds.some((id) =>
      Option.isSome(get(input.shellStateValueAtom(id)).snapshot),
    );
    const next = holdsList && silent.size > 0 ? silent : NONE_SILENT;
    const previous = Option.getOrUndefined(get.self<ReadonlySet<EnvironmentId>>());
    return previous !== undefined &&
      previous.size === next.size &&
      [...next].every((id) => previous.has(id))
      ? previous
      : next;
  }).pipe(Atom.withLabel("silent-environment-ids"));
  /** Whether a connected machine owes its list and still has time for it. */
  const isWithinGraceAtom = Atom.make((get) =>
    [...enabledEnvironmentIds(get(input.catalogValueAtom))].some(
      (id) => get(owesSinceAtom(id)) !== null && !get(overdueAtom(id)),
    ),
  ).pipe(Atom.withLabel("silent-environment-within-grace"));
  return { silentEnvironmentIdsAtom, isWithinGraceAtom };
}
