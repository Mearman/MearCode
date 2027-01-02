import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { usePortalContainer } from "./portal-container";

/**
 * For a fixed element that can lie over a browser page and is not one of the popups here. A desktop
 * page is a native view above the window's own content, and steps aside for what floats outside the
 * app's tree only.
 */
export function WindowOverlay({ children }: { readonly children: ReactNode }) {
  return createPortal(children, usePortalContainer() ?? document.body);
}
