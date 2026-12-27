import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";

/** How long a connected machine may take over its thread list before views go on without it. */
export const SILENT_ENVIRONMENT_GRACE_MS = 4_000;

const NONE_SILENT: ReadonlySet<EnvironmentId> = new Set();

/**
 * Machines that are connected but have not sent their thread list within the grace time, while
 * another machine's list is here. A view that waits for every machine leaves these out, and must
 * not conclude from them that something does not exist. One leaves the set as its list arrives.
 */
export function createSilentEnvironmentIdsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
}): Atom.Atom<ReadonlySet<EnvironmentId>> {
  const owesListAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(input.shellStateValueAtom(environmentId)).status !== "live" &&
        Option.exists(
          AsyncResult.value(get(input.connectionStateAtom(environmentId))),
          (connection) => connection.phase === "connected",
        ),
    ),
  );
  const silentAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): boolean => {
      if (!get(owesListAtom(environmentId))) return false;
      // oxlint-disable-next-line effecttsgo/global-timers -- An atom's own timer, outside an Effect runtime.
      const timer = setTimeout(() => get.setSelf(true), SILENT_ENVIRONMENT_GRACE_MS);
      get.addFinalizer(() => clearTimeout(timer));
      return false;
    }),
  );
  return Atom.make((get): ReadonlySet<EnvironmentId> => {
    const environmentIds = [...enabledEnvironmentIds(get(input.catalogValueAtom))];
    const silent = new Set(environmentIds.filter((id) => get(silentAtom(id))));
    const answered = environmentIds.some(
      (id) => !silent.has(id) && Option.isSome(get(input.shellStateValueAtom(id)).snapshot),
    );
    const next = answered && silent.size > 0 ? silent : NONE_SILENT;
    const previous = Option.getOrUndefined(get.self<ReadonlySet<EnvironmentId>>());
    return previous !== undefined &&
      previous.size === next.size &&
      [...next].every((id) => previous.has(id))
      ? previous
      : next;
  }).pipe(Atom.withLabel("silent-environment-ids"));
}
