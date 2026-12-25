import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { threadAncestors } from "./threadAncestors";

const ref = (id: string) => scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make(id));

it("walks to the root, and stops at a thread it does not know or has seen", () => {
  const parents: Record<string, string | null> = {
    c: "b",
    b: "a",
    a: null,
    x: "y",
    y: "x",
    z: "q",
  };
  const read = ({ threadId }: { threadId: string }) =>
    threadId in parents
      ? { title: threadId.toUpperCase(), lineage: { parentThreadId: parents[threadId] } as never }
      : null;
  const titles = (id: string) => threadAncestors(ref(id), read).map(({ title }) => title);

  expect(titles("c")).toEqual(["B", "A"]);
  expect(titles("x")).toEqual(["Y"]);
  expect(titles("z")).toEqual([]);
});
