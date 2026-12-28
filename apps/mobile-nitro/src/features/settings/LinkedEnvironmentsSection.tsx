import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import {
  peerLinkHealth,
  peerLinkHealthText,
  peerLinkOffersRelink,
} from "@t3tools/client-runtime/state/peerLinks";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect } from "react";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { openLinkAgainSheet } from "../thread/LinkRequestCard.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { ActionRow, TextBlock } from "./controls.tsx";

/** apps/mobile's LinkedEnvironmentsSection: the machines this one links to, and how each link is. */
export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canRead = useEnvironmentScope(props.environmentId, AuthAccessReadScope);
  return canRead && offersLinkedEnvironments(config) ? <LinkRows {...props} /> : null;
}

function LinkRows(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const m = useMessages();
  const listAtom = peerLinkEnvironment.list({ environmentId: props.environmentId, input: {} });
  const links = AsyncResult.getOrElse(useAtomValue(listAtom), () => null)?.links ?? [];
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(props.environmentId));
  const now = DateTime.makeUnsafe(useNowMinuteMs());
  const focused = useIsFocused();
  const shown = useAppForeground() && focused;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links change outside this app and are not pushed, so showing the page asks the server again
  useEffect(() => {
    if (shown && !appAtomRegistry.get(listAtom).waiting) appAtomRegistry.refresh(listAtom);
  }, [shown, listAtom]);
  if (links.length === 0) return null;
  return (
    <GroupedSection title={m(msg`Linked from ${{ environment: props.environmentLabel }}`)}>
      {links.map((link) => {
        const health = peerLinkHealth(link, now);
        const working =
          health.kind === "unchecked" ||
          (health.kind === "reachable" && health.expiresInDays === null);
        return (
          <View key={link.environmentId}>
            <TextBlock
              title={link.label}
              lines={[peerLinkHealthText(health, m)]}
              {...(working ? {} : { tone: "danger" as const })}
            />
            {canLink && peerLinkOffersRelink(health) ? (
              <ActionRow
                icon="link"
                title={m(msg("Link again…"))}
                onPress={() => openLinkAgainSheet(props.environmentId, link)}
              />
            ) : null}
          </View>
        );
      })}
    </GroupedSection>
  );
}
