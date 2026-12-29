import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { lowDataAtom } from "./lowData.ts";

/** What the person opened in low-data mode. It stays opened until the app closes. */
const openedAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("low-data:opened"),
);

const familyKey = (environmentId: EnvironmentId, item: unknown) =>
  JSON.stringify([environmentId, item]);

const heldBackFamily = Atom.family((key: string) => {
  const [environmentId] = JSON.parse(key) as [EnvironmentId, unknown];
  return Atom.make((get) => get(lowDataAtom(environmentId)) && !get(openedAtom).has(key)).pipe(
    Atom.withLabel(`low-data:held-back:${key}`),
  );
});

/**
 * Whether something that would load by itself waits for the person to open it. `item` names it
 * within its machine, such as an asset resource: two views of one item open together.
 */
export const heldBackAtom = (environmentId: EnvironmentId, item: unknown): Atom.Atom<boolean> =>
  heldBackFamily(familyKey(environmentId, item));

/** Lets one item load. */
export const openHeldBack = (
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  item: unknown,
): void =>
  registry.update(openedAtom, (opened) => new Set(opened).add(familyKey(environmentId, item)));
