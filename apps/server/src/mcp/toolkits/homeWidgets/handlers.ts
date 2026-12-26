import type { HomeWidget, HomeWidgetError } from "@t3tools/contracts/homeWidget";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as HomeWidgets from "../../../homeWidgets.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HomeWidgetToolkit } from "./tools.ts";

const PLACEMENT =
  "Saved. On their phone, the user long-presses the Home Screen, adds the T3 Code widget, and picks this one by title. It updates when the T3 Code app syncs.";

const toFailure = (error: HomeWidgetError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** Newest first, then by id, since several may be made at once. */
const byCreation = (left: HomeWidget, right: HomeWidget) =>
  right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id);

const linkedCallers = { refused: "change this environment's Home Screen widgets" } as const;

export const layer = McpToolAccess.toLayer(HomeWidgetToolkit, {
  t3_widget_set: McpToolAccess.writes(
    ({ id, title, elements }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const widgets = yield* HomeWidgets.HomeWidgetService;
        const widget = yield* widgets
          .set({ id, content: { title, elements }, threadId: scope.thread?.threadId })
          .pipe(Effect.mapError(toFailure));
        return { widget, placement: PLACEMENT };
      }),
    { linkedCallers },
  ),
  t3_widget_list: McpToolAccess.reads(({ cursor }) =>
    HomeWidgets.HomeWidgetService.pipe(
      Effect.flatMap((widgets) => widgets.list()),
      // Newest change first would move a row between two pages, so pages go by what stays.
      Effect.map((reply) =>
        cursor === undefined ? reply : { ...reply, widgets: reply.widgets.toSorted(byCreation) },
      ),
      Effect.mapError(toFailure),
    ),
  ),
  t3_widget_delete: McpToolAccess.writes(
    ({ id }) =>
      HomeWidgets.HomeWidgetService.pipe(
        Effect.flatMap((widgets) => widgets.delete(id)),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
});
