import type { ReactNode } from "react";

import { PortalContainerContext } from "../components/ui/portal-container";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { OwnerWindowContext } from "../lib/ownerWindow";

import type { Stage } from "./stage";

/** What a part of the app needs around it to work in a stage, as `ThreadPopoutWindow` gives a pop-out. */
export function StageContent({
  stage,
  children,
}: {
  readonly stage: Stage;
  readonly children: ReactNode;
}) {
  return (
    <OwnerWindowContext value={stage.window}>
      <PortalContainerContext value={stage.popups}>
        <SharedTooltipProvider>{children}</SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>
  );
}
