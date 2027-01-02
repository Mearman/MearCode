import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** Base UI updates omit undefined; clear actions with defined actionProps and empty children, treated as
 * invisible. */
export function hasVisibleToastAction(actionProps: unknown): boolean {
  if (actionProps == null || typeof actionProps !== "object") {
    return false;
  }
  if (!("children" in actionProps)) {
    return false;
  }
  const children = actionProps.children;
  return children != null && children !== false && children !== "";
}

const LONG_ERROR_TOAST_DESCRIPTION_MIN_CHARS = 180;

export function isLongErrorToastDescription(type: unknown, description: unknown): boolean {
  return (
    type === "error" &&
    typeof description === "string" &&
    description.length >= LONG_ERROR_TOAST_DESCRIPTION_MIN_CHARS
  );
}

export function shouldHideCollapsedToastContent(
  visibleToastIndex: number,
  visibleToastCount: number,
): boolean {
  if (visibleToastCount <= 1) return false;
  return visibleToastIndex > 0;
}

type ToastWithHeight = {
  height?: number | null | undefined;
};

type ToastWithTransitionStatus = {
  transitionStatus?: "starting" | "ending" | undefined;
};

type ToastWithLayoutProps = ToastWithHeight & ToastWithTransitionStatus;

type VisibleToastLayoutItem<TToast extends object> = {
  toast: TToast;
  visibleIndex: number;
  offsetY: number;
};

export function buildVisibleToastLayout<TToast extends object>(
  visibleToasts: readonly (TToast & ToastWithLayoutProps)[],
): {
  frontmostHeight: number;
  items: VisibleToastLayoutItem<TToast & ToastWithLayoutProps>[];
} {
  let fullIndex = 0;
  let fullOffsetY = 0;
  let liveIndex = 0;
  let liveOffsetY = 0;

  const items: VisibleToastLayoutItem<TToast & ToastWithLayoutProps>[] = visibleToasts.map(
    (toast) => {
      const height = normalizeToastHeight(toast.height);

      if (toast.transitionStatus === "ending") {
        const item = {
          toast,
          visibleIndex: fullIndex,
          offsetY: fullOffsetY,
        };
        fullOffsetY += height;
        fullIndex += 1;
        return item;
      }

      const item = {
        toast,
        visibleIndex: liveIndex,
        offsetY: liveOffsetY,
      };

      fullOffsetY += height;
      fullIndex += 1;
      liveOffsetY += height;
      liveIndex += 1;
      return item;
    },
  );

  const frontmostLiveToast = visibleToasts.find((toast) => toast.transitionStatus !== "ending");

  return {
    frontmostHeight: normalizeToastHeight(frontmostLiveToast?.height),
    items,
  };
}

function normalizeToastHeight(height: number | null | undefined): number {
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 0;
}

export function shouldRenderThreadScopedToast(
  data:
    | {
        threadRef?: ScopedThreadRef | null;
        threadId?: ThreadId | null;
      }
    | undefined,
  /** The threads whose chats are on screen. */
  shownThreads: ReadonlyArray<Pick<ScopedThreadRef, "environmentId" | "threadId">>,
): boolean {
  const threadRef = data?.threadRef;
  if (threadRef) {
    return shownThreads.some(
      (shown) =>
        shown.environmentId === threadRef.environmentId && shown.threadId === threadRef.threadId,
    );
  }

  const toastThreadId = data?.threadId;
  if (!toastThreadId) {
    return true;
  }

  return shownThreads.some((shown) => shown.threadId === toastThreadId);
}

/** The gap between toasts of an open stack, and how far each peeks out of a closed one. */
const TOAST_STACK_STEP = 12;
/** Base UI measures a toast after it first draws it, so a new one needs some room to be drawn in. */
const UNMEASURED_TOAST_HEIGHT = 64;

/** How much room a stack of toasts takes, closed or open. */
export function resolveToastStackHeight(
  layout: {
    readonly frontmostHeight: number;
    readonly items: ReadonlyArray<{
      readonly offsetY: number;
      readonly toast: { readonly height?: number | null | undefined };
    }>;
  },
  expanded: boolean,
): number {
  if (layout.items.length === 0) return 0;
  const steps = (layout.items.length - 1) * TOAST_STACK_STEP;
  if (!expanded) return Math.max(layout.frontmostHeight, UNMEASURED_TOAST_HEIGHT) + steps;
  return (
    Math.max(
      ...layout.items.map(({ offsetY, toast }) => offsetY + normalizeToastHeight(toast.height)),
      UNMEASURED_TOAST_HEIGHT,
    ) + steps
  );
}
