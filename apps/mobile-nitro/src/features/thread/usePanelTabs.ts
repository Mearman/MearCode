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
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";

import { appAtomRegistry } from "../../state/registry.ts";
import type { HeaderMenu, MenuItem } from "../../ui/NavigationBar.tsx";
import {
  type HardwareKeyboardCommand,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";

const PANEL_ICONS: Readonly<Record<string, string>> = {
  files: "folder",
  git: "arrow.triangle.branch",
  review: "doc.plaintext",
  terminal: "terminal",
  agents: "person.2",
  browser: "globe",
  device: "iphone",
  preview: "bubble.left",
};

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
}: {
  /** The panels this thread can show, by key. */
  readonly titles: Readonly<Record<string, string | undefined>>;
  readonly onShow: (key: string) => void;
  /** Hears that the last panel closed. */
  readonly onClosed: () => void;
  readonly enabled: boolean;
  /** A hidden panel has nothing to close. */
  readonly isVisible: boolean;
}): { readonly active: string | undefined; readonly menu: HeaderMenu | null } {
  const m = useMessages();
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
  if (!enabled || (active === undefined && !canReopen)) return { active, menu: null };
  const index = active === undefined ? -1 : open.indexOf(active);
  const items: MenuItem[] = open.map((key) => ({
    id: `panel:${key}`,
    title: titles[key] ?? key,
    icon: PANEL_ICONS[key] ?? "sidebar.right",
    selected: key === active,
    onPress: () => onShow(key),
  }));
  if (isVisible && active !== undefined) {
    items.push({
      id: "close-panel",
      title: m(msg`Close ${{ title: titles[active] ?? active }}`),
      icon: "xmark",
      onPress: () => close(active),
    });
  }
  if (isVisible && active !== undefined && open.length > 1) {
    items.push({
      id: "close-other-panels",
      title: m(msg("Close others")),
      icon: "xmark.circle",
      onPress: () => settle(update((last) => closeOtherPanelTabs(last, active))),
    });
    if (index > 0) {
      items.push({
        id: "panel-earlier",
        title: m(msg("Move up")),
        icon: "arrow.up",
        onPress: () => void update((last) => movePanelTab(last, active, -1)),
      });
    }
    if (index < open.length - 1) {
      items.push({
        id: "panel-later",
        title: m(msg("Move down")),
        icon: "arrow.down",
        onPress: () => void update((last) => movePanelTab(last, active, 1)),
      });
    }
  }
  if (canReopen) {
    items.push({
      id: "reopen-panel",
      title: m(msg("Reopen closed panel")),
      icon: "arrow.uturn.backward",
      onPress: reopen,
    });
  }
  return {
    active,
    menu: { id: "panels", title: m(msg("Open panels")), icon: "sidebar.right", items },
  };
}
