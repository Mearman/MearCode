import {
  HEADING_SHELVES,
  headingShelfKey,
  threadGroupCollapsed,
  toggleThreadGroupCollapse,
  type HeadingShelf,
} from "@t3tools/client-runtime/state/thread-groups";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarSection } from "../Sidebar.logic";

const COLLAPSED_GROUPS_KEY = "t3code:sidebar:collapsed-groups";
const OPEN_SHELVES_KEY = "t3code:sidebar:open-heading-shelves";
const HeadingKeys = Schema.Array(Schema.String);
const MAX_OPEN_SHELVES = 200;
const NONE: ReadonlyArray<string> = [];

/**
 * Which groups are collapsed and which shelves are open under each heading. Project folders keep
 * their collapsed state in the UI store; only their shelves are saved here.
 */
export function useSidebarHeadingStates() {
  const [collapsedKeys, setCollapsedKeys] = useLocalStorage(
    COLLAPSED_GROUPS_KEY,
    NONE,
    HeadingKeys,
  );
  const [openShelves, setOpenShelves] = useLocalStorage(OPEN_SHELVES_KEY, NONE, HeadingKeys);
  const toggled = new Set(collapsedKeys);
  const openShelfKeys: ReadonlySet<string> = new Set(openShelves);
  const setShelves = (headingKey: string, open: ReadonlySet<HeadingShelf>) =>
    setOpenShelves((keys) => {
      const own = new Set(HEADING_SHELVES.map((shelf) => headingShelfKey(headingKey, shelf)));
      return [
        ...keys.filter((key) => !own.has(key)),
        ...[...open].map((shelf) => headingShelfKey(headingKey, shelf)),
      ].slice(-MAX_OPEN_SHELVES);
    });
  return {
    openShelfKeys,
    openShelvesOf: (headingKey: string): ReadonlySet<HeadingShelf> =>
      new Set(
        HEADING_SHELVES.filter((shelf) => openShelfKeys.has(headingShelfKey(headingKey, shelf))),
      ),
    setShelves,
    toggleShelf: (headingKey: string, shelf: HeadingShelf) => {
      const key = headingShelfKey(headingKey, shelf);
      setOpenShelves((keys) =>
        keys.includes(key)
          ? keys.filter((other) => other !== key)
          : [...keys, key].slice(-MAX_OPEN_SHELVES),
      );
    },
    groupCollapsed: (section: SidebarSection, groupId: string) =>
      threadGroupCollapsed(section, groupId, toggled),
    setGroupCollapsed: (section: SidebarSection, groupId: string, collapsed: boolean) => {
      if (collapsed !== threadGroupCollapsed(section, groupId, toggled)) {
        setCollapsedKeys((keys) => toggleThreadGroupCollapse(keys, section, groupId));
      }
    },
  };
}
