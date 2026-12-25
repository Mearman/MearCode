import type { ThreadHeadingState } from "@t3tools/client-runtime/state/thread-groups";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarHeadingChevron } from "./SidebarHeadingChevron";

const look = async (state: ThreadHeadingState) => {
  await using screen = await render(<SidebarHeadingChevron state={state} className="size-3" />);
  const icon = screen.container.querySelector("svg")?.getAttribute("class") ?? "";
  return {
    arrow: icon.includes("lucide-chevrons-down") ? "double" : "single",
    rotated: icon.includes("-rotate-90"),
    dot: screen.container.querySelector("[data-heading-working-dot]") !== null,
    label: screen.container.textContent,
  };
};

describe("SidebarHeadingChevron", () => {
  it.each([
    ["collapsed", { arrow: "single", rotated: true, dot: false, label: "" }],
    ["unsettled", { arrow: "single", rotated: false, dot: false, label: "" }],
    ["working", { arrow: "single", rotated: false, dot: true, label: "Showing working threads" }],
    ["expanded", { arrow: "double", rotated: false, dot: false, label: "Showing settled threads" }],
  ] as const)("draws %s apart from the rest", async (state, expected) => {
    expect(await look(state)).toEqual(expected);
  });
});
