import * as Atom from "effect/reactivity/Atom";

/**
 * The panels a mobile window has open, as the tabs of its one panel. Web keeps a thread's tabs in its
 * layout. Here they stay open from thread to thread, as the panel's column does. A key names a kind of
 * panel, such as the files.
 */
export interface PanelTabs {
  /** In the order a switcher lists them. */
  readonly open: ReadonlyArray<string>;
  /** Undefined only while none is open. */
  readonly active: string | undefined;
  /** The last one closed is last. */
  readonly closed: ReadonlyArray<{ readonly key: string; readonly index: number }>;
}

export const NO_PANEL_TABS: PanelTabs = { open: [], active: undefined, closed: [] };

export const panelTabsAtom = Atom.make<PanelTabs>(NO_PANEL_TABS).pipe(
  Atom.keepAlive,
  Atom.withLabel("panel-tabs"),
);

/** The panel on screen for a thread, which may not have the one shown last. */
export const shownPanelTab = (
  { open, active }: PanelTabs,
  canShow: (key: string) => boolean,
): string | undefined =>
  active !== undefined && canShow(active) ? active : open.find((key) => canShow(key));

/** Shows a panel, which takes a tab at the end unless it has one. */
export function openPanelTab(tabs: PanelTabs, key: string): PanelTabs {
  if (tabs.open.includes(key)) return tabs.active === key ? tabs : { ...tabs, active: key };
  return {
    open: [...tabs.open, key],
    active: key,
    closed: tabs.closed.filter((last) => last.key !== key),
  };
}

/** Closes a panel. The one that takes its place shows next, if it was the one on screen. */
export function closePanelTab(tabs: PanelTabs, key: string): PanelTabs {
  const index = tabs.open.indexOf(key);
  if (index === -1) return tabs;
  const open = tabs.open.filter((other) => other !== key);
  return {
    open,
    active: tabs.active === key ? open[Math.min(index, open.length - 1)] : tabs.active,
    closed: [...tabs.closed, { key, index }],
  };
}

export const closeOtherPanelTabs = (tabs: PanelTabs, key: string): PanelTabs =>
  tabs.open.reduce(
    (rest, other) => (other === key ? rest : closePanelTab(rest, other)),
    openPanelTab(tabs, key),
  );

/** Puts a panel past the next or previous one. The same object where there is none. */
export function movePanelTab(tabs: PanelTabs, key: string, step: 1 | -1): PanelTabs {
  const index = tabs.open.indexOf(key);
  const other = tabs.open[index + step];
  if (index === -1 || other === undefined) return tabs;
  return {
    ...tabs,
    open: tabs.open.map((at) => (at === key ? other : at === other ? key : at)),
  };
}

/** Opens the last closed panel again where it was. `canOpen` passes over those a thread has not. */
export function reopenPanelTab(
  tabs: PanelTabs,
  canOpen: (key: string) => boolean = () => true,
): PanelTabs {
  const last = tabs.closed.findLast(({ key }) => canOpen(key));
  if (last === undefined) return tabs;
  return {
    open: [...tabs.open.slice(0, last.index), last.key, ...tabs.open.slice(last.index)],
    active: last.key,
    closed: tabs.closed.filter((other) => other !== last),
  };
}

/** The panel a step away in the switcher's order, around the ends. Undefined for the only one. */
export function nextPanelTab(
  { open, active }: PanelTabs,
  step: 1 | -1,
  canOpen: (key: string) => boolean = () => true,
): string | undefined {
  const keys = open.filter(canOpen);
  if (keys.length < 2) return undefined;
  const index = active === undefined ? -1 : keys.indexOf(active);
  return keys[(index + step + keys.length) % keys.length];
}
