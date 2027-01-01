import { useAtomValue } from "@effect/atom-react";
import {
  closeOtherPanelTabs,
  closePanelTab,
  movePanelTab,
  nextPanelTab,
  openPanelTab,
  type PanelTabs,
  panelTabsAtom,
  reopenPanelTab,
  shownPanelTab,
} from "@t3tools/client-runtime/panel-tabs";
import { useGT } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  type HardwareKeyboardCommand,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands";

const update = (change: (tabs: PanelTabs) => PanelTabs): PanelTabs => {
  const next = change(appAtomRegistry.get(panelTabsAtom));
  appAtomRegistry.set(panelTabsAtom, next);
  return next;
};

/** Gives a panel a tab, and shows it in the window's panel. */
export const openPanel = (key: string): void => void update((tabs) => openPanelTab(tabs, key));

/** The panels the window has open, and the menu that goes between them. */
export function usePanelTabs({
  titles,
  onShow,
  onClosed,
  enabled,
  isVisible,
  isFocused,
}: {
  /** The panels this thread can show, by key. */
  readonly titles: Readonly<Record<string, string | undefined>>;
  readonly onShow: (key: string) => void;
  /** Hears that the last panel closed. */
  readonly onClosed: () => void;
  readonly enabled: boolean;
  /** A hidden panel has nothing to close. */
  readonly isVisible: boolean;
  /** Whether the thread's screen is in front. */
  readonly isFocused: () => boolean;
}): { readonly active: string | undefined; readonly menuItem: AppBarMenuItem | null } {
  const gt = useGT();
  const tabs = useAtomValue(panelTabsAtom);
  const canShow = (key: string) => titles[key] !== undefined;
  const open = tabs.open.filter(canShow);
  const active = shownPanelTab(tabs, canShow);
  const settle = (next: PanelTabs) => {
    const shown = shownPanelTab(next, canShow);
    if (shown === undefined) onClosed();
    else if (shown !== active) onShow(shown);
  };
  const close = (key: string) => settle(update((last) => closePanelTab(last, key)));
  const reopen = () => settle(update((last) => reopenPanelTab(last, canShow)));
  const canReopen = tabs.closed.some(({ key }) => canShow(key));
  // Only what has something to do, so that the system keeps the other keys.
  const commands: HardwareKeyboardCommand[] = [];
  if (enabled && open.length > 1) commands.push("nextPanel");
  if (enabled && isVisible && active !== undefined) commands.push("closePanel");
  if (enabled && canReopen) commands.push("reopenPanel");
  useHardwareKeyboardCommand(commands, (command) => {
    if (!isFocused()) return false;
    if (command === "reopenPanel") {
      if (!canReopen) return false;
      reopen();
    } else if (active === undefined) return false;
    else if (command === "closePanel") close(active);
    else {
      const next = nextPanelTab({ ...tabs, active }, 1, canShow);
      if (next === undefined) return false;
      onShow(next);
    }
    return true;
  });
  if (!enabled || (active === undefined && !canReopen)) return { active, menuItem: null };
  const index = active === undefined ? -1 : open.indexOf(active);
  const items: AppBarMenuItem[] = [
    {
      id: "open-panels",
      inline: true,
      items: open.map((key) => ({
        id: `panel:${key}`,
        title: titles[key] ?? key,
        selected: key === active,
        onPress: () => onShow(key),
      })),
    },
  ];
  if (isVisible && active !== undefined) {
    items.push({
      id: "close-panel",
      title: gt`Close ${{ title: titles[active] ?? active }}`,
      icon: "xmark",
      onPress: () => close(active),
    });
  }
  if (isVisible && active !== undefined && open.length > 1) {
    items.push({
      id: "close-other-panels",
      title: gt`Close others`,
      icon: "xmark.circle",
      onPress: () => settle(update((last) => closeOtherPanelTabs(last, active))),
    });
    if (index > 0) {
      items.push({
        id: "panel-earlier",
        title: gt`Move up`,
        icon: "arrow.up",
        onPress: () => void update((last) => movePanelTab(last, active, -1)),
      });
    }
    if (index < open.length - 1) {
      items.push({
        id: "panel-later",
        title: gt`Move down`,
        icon: "arrow.down",
        onPress: () => void update((last) => movePanelTab(last, active, 1)),
      });
    }
  }
  if (canReopen) {
    items.push({
      id: "reopen-panel",
      title: gt`Reopen closed panel`,
      icon: "arrow.uturn.backward",
      onPress: reopen,
    });
  }
  return {
    active,
    menuItem: { id: "panels", title: gt`Open panels`, icon: "sidebar.right", items },
  };
}
