import { useAtomValue } from "@effect/atom-react";
import type { PermissionNotice } from "@t3tools/client-runtime/connection";
import { permissionCheckRows } from "@t3tools/client-runtime/state/permission-check";
import { T, useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { permissionCheck } from "../../state/permissionCheck";
import { environmentPresentations } from "../../state/presentation";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function PermissionNotices({
  notices,
}: {
  readonly notices: ReadonlyArray<PermissionNotice>;
}) {
  return (
    <ul className="grid gap-2 text-xs">
      {notices.map((notice) => (
        <li key={notice.key}>
          <p className="wrap-anywhere text-warning-foreground">{notice.title}</p>
          {notice.fix === null ? null : (
            <p className="wrap-anywhere text-foreground">{notice.fix}</p>
          )}
          {notice.detail === null ? null : <p className="text-muted-foreground">{notice.detail}</p>}
        </li>
      ))}
    </ul>
  );
}

export function usePermissionCheck() {
  const state = useAtomValue(permissionCheck.stateAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const now = useNowMinute();
  const messages = useMessages();
  return {
    running: state.running,
    rows: permissionCheckRows(state, presentations, Date.parse(`${now}:00Z`), messages),
  };
}

/** Lists what this device and every machine need and cannot use, and checks again on request. */
export function PermissionCheckSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { running, rows } = usePermissionCheck();
  return (
    <SettingsRow
      {...setting("permission-check")}
      description={gt`Lists the permissions and folders T3 Code needs and cannot use, on this device and on every connected machine, and how to fix each.`}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={running}
          onClick={() => void permissionCheck.run(appAtomRegistry)}
        >
          {running ? <T>Checking…</T> : <T>Check now</T>}
        </Button>
      }
    >
      {rows.length === 0 ? null : (
        <div role="status" className="mt-3 grid gap-3 pb-3">
          {rows.map((row) => (
            <section key={row.key} aria-label={row.label} className="grid gap-1">
              <h3 className="wrap-anywhere text-xs font-medium text-foreground">{row.label}</h3>
              {row.notices.length === 0 ? null : <PermissionNotices notices={row.notices} />}
              {row.status === null ? null : (
                <p className="text-xs text-muted-foreground">{row.status}</p>
              )}
            </section>
          ))}
        </div>
      )}
    </SettingsRow>
  );
}
