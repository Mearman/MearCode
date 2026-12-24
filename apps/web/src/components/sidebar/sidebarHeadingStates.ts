import {
  threadGroupCollapsed,
  threadHeadingState,
  toggleThreadGroupCollapse,
  type ThreadHeadingState,
} from "@t3tools/client-runtime/state/thread-groups";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarSection } from "../Sidebar.logic";

const COLLAPSED_GROUPS_KEY = "t3code:sidebar:collapsed-groups";
const EXPANDED_HEADINGS_KEY = "t3code:sidebar:expanded-headings";
const HeadingKeys = Schema.Array(Schema.String);
const MAX_EXPANDED_HEADINGS = 200;
const NONE: ReadonlyArray<string> = [];

/**
 * Which headings are collapsed or also list their settled threads. Project folders keep their
 * collapsed state in the UI store; only their settled expansion is saved here.
 */
export function useSidebarHeadingStates() {
  const [collapsedKeys, setCollapsedKeys] = useLocalStorage(
    COLLAPSED_GROUPS_KEY,
    NONE,
    HeadingKeys,
  );
  const [expandedKeys, setExpandedKeys] = useLocalStorage(EXPANDED_HEADINGS_KEY, NONE, HeadingKeys);
  const toggled = new Set(collapsedKeys);
  const expanded = new Set(expandedKeys);
  const setShowsSettled = (key: string, shows: boolean) =>
    setExpandedKeys((keys) => {
      const others = keys.filter((other) => other !== key);
      return shows ? [...others, key].slice(-MAX_EXPANDED_HEADINGS) : others;
    });
  return {
    showsSettled: (key: string) => expanded.has(key),
    setShowsSettled,
    // Snoozed and Settled hold threads set aside, so their groups have two states.
    groupState: (section: SidebarSection, groupId: string): ThreadHeadingState =>
      threadHeadingState(
        threadGroupCollapsed(section, groupId, toggled),
        section !== "snoozed" && section !== "settled" && expanded.has(groupId),
      ),
    setGroupState: (section: SidebarSection, groupId: string, state: ThreadHeadingState) => {
      if ((state === "collapsed") !== threadGroupCollapsed(section, groupId, toggled)) {
        setCollapsedKeys((keys) => toggleThreadGroupCollapse(keys, section, groupId));
      }
      if (section !== "snoozed" && section !== "settled") {
        setShowsSettled(groupId, state === "expanded");
      }
    },
  };
}
