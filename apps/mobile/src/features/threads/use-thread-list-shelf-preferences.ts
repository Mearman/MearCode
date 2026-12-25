import { useAtomValue } from "@effect/atom-react";
import {
  HEADING_SHELVES,
  headingShelfKey,
  stepThreadHeading,
  type HeadingShelf,
  threadFolderHeadingKey,
  threadGroupCollapsed,
  toggleThreadGroupCollapse,
} from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListGroupHeading } from "@t3tools/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const openShelves = loaded ? preferencesResult.value.threadListOpenShelves : null;
  const openShelfKeys = useMemo(() => new Set(openShelves ?? []), [openShelves]);
  const toggledGroups = loaded ? preferencesResult.value.threadListToggledGroups : null;
  const toggledGroupKeys = useMemo(() => new Set(toggledGroups ?? []), [toggledGroups]);

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const withHeading = (keys: readonly string[] | undefined, key: string, present: boolean) => {
    const others = (keys ?? []).filter((other) => other !== key);
    return present ? [...others, key] : others;
  };
  const openOf = (keys: readonly string[] | undefined, headingKey: string) =>
    new Set(HEADING_SHELVES.filter((shelf) => keys?.includes(headingShelfKey(headingKey, shelf))));
  const withShelves = (
    keys: readonly string[] | undefined,
    headingKey: string,
    open: ReadonlySet<HeadingShelf>,
  ) =>
    HEADING_SHELVES.reduce<readonly string[]>(
      (next, shelf) => withHeading(next, headingShelfKey(headingKey, shelf), open.has(shelf)),
      keys ?? [],
    );
  const toggleProjectFolder = (folderKey: string, present: readonly HeadingShelf[]) => {
    if (!loaded) return;
    const key = threadFolderHeadingKey(folderKey);
    void savePreferences({
      transform: (current) => {
        const next = stepThreadHeading(
          {
            collapsed: current.threadListCollapsedProjectFolders?.includes(folderKey) === true,
            open: openOf(current.threadListOpenShelves, key),
          },
          present,
        );
        return {
          threadListCollapsedProjectFolders: withHeading(
            current.threadListCollapsedProjectFolders,
            folderKey,
            next.collapsed,
          ),
          threadListOpenShelves: withShelves(current.threadListOpenShelves, key, next.open),
        };
      },
    });
  };

  // Snoozed and Settled groups have no shelves, so a press only opens and closes them.
  const toggleThreadGroup = ({ key, section, group, present }: ThreadListGroupHeading) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const toggled = current.threadListToggledGroups ?? [];
        const collapsed = threadGroupCollapsed(section, group.id, new Set(toggled));
        const next = stepThreadHeading(
          { collapsed, open: openOf(current.threadListOpenShelves, key) },
          present,
        );
        return {
          ...(next.collapsed === collapsed
            ? {}
            : { threadListToggledGroups: toggleThreadGroupCollapse(toggled, section, group.id) }),
          threadListOpenShelves: withShelves(current.threadListOpenShelves, key, next.open),
        };
      },
    });
  };
  const toggleHeadingShelf = (headingKey: string, shelf: HeadingShelf) => {
    if (!loaded) return;
    const key = headingShelfKey(headingKey, shelf);
    void savePreferences({
      transform: (current) => ({
        threadListOpenShelves: withHeading(
          current.threadListOpenShelves,
          key,
          current.threadListOpenShelves?.includes(key) !== true,
        ),
      }),
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    openShelfKeys,
    toggleHeadingShelf,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
