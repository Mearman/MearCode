import { useAtomValue } from "@effect/atom-react";
import {
  nextThreadHeadingState,
  threadFolderHeadingKey,
  threadGroupCollapsed,
  threadHeadingState,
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
  const expandedHeadings = loaded ? preferencesResult.value.threadListExpandedHeadings : null;
  const expandedHeadingKeys = useMemo(() => new Set(expandedHeadings ?? []), [expandedHeadings]);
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
  const toggleProjectFolder = (folderKey: string, canExpand: boolean) => {
    if (!loaded) return;
    const key = threadFolderHeadingKey(folderKey);
    void savePreferences({
      transform: (current) => {
        const next = nextThreadHeadingState(
          threadHeadingState(
            current.threadListCollapsedProjectFolders?.includes(folderKey) === true,
            current.threadListExpandedHeadings?.includes(key) === true,
          ),
          canExpand,
        );
        return {
          threadListCollapsedProjectFolders: withHeading(
            current.threadListCollapsedProjectFolders,
            folderKey,
            next === "collapsed",
          ),
          threadListExpandedHeadings: withHeading(
            current.threadListExpandedHeadings,
            key,
            next === "expanded",
          ),
        };
      },
    });
  };

  const toggleThreadGroup = ({ section, group, canExpand }: ThreadListGroupHeading) => {
    if (!loaded) return;
    // Snoozed and Settled groups have two states.
    const parked = section === "snoozed" || section === "settled";
    void savePreferences({
      transform: (current) => {
        const toggled = current.threadListToggledGroups ?? [];
        const collapsed = threadGroupCollapsed(section, group.id, new Set(toggled));
        const next = nextThreadHeadingState(
          threadHeadingState(
            collapsed,
            !parked && current.threadListExpandedHeadings?.includes(group.id) === true,
          ),
          !parked && canExpand,
        );
        return {
          ...((next === "collapsed") === collapsed
            ? {}
            : { threadListToggledGroups: toggleThreadGroupCollapse(toggled, section, group.id) }),
          ...(parked
            ? {}
            : {
                threadListExpandedHeadings: withHeading(
                  current.threadListExpandedHeadings,
                  group.id,
                  next === "expanded",
                ),
              }),
        };
      },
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
    expandedHeadingKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
