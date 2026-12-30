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

it("stops breadcrumbs at a fork source while keeping side-chat context", () => {
  const source = ThreadId.make("source");
  const fork = ThreadId.make("fork");
  const read = ({ threadId }: { threadId: ThreadId }) => ({
    title: threadId,
    lineage: {
      rootThreadId: source,
      parentThreadId: threadId === source ? null : threadId === fork ? source : fork,
      relationshipToParent:
        threadId === source
          ? null
          : threadId === fork || threadId === "side"
            ? ("fork" as const)
            : ("subagent" as const),
      ...(threadId === "side" ? { sideChat: true } : {}),
    },
  });

  expect(threadAncestors(ref("child"), read, "breadcrumb").map(({ title }) => title)).toEqual([
    "fork",
  ]);
  expect(threadAncestors(ref("child"), read).map(({ title }) => title)).toEqual(["fork", "source"]);
  expect(threadAncestors(ref("side"), read, "breadcrumb").map(({ title }) => title)).toEqual([
    "fork",
  ]);
});
