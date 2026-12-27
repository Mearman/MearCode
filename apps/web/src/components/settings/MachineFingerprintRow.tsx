import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  MACHINE_FINGERPRINT_HELP,
  machineFingerprint,
  machineFingerprintText,
} from "@t3tools/client-runtime/machine-fingerprint";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The fingerprint a person compares with the one the machine itself shows. */
export function MachineFingerprintRow({
  environment,
}: {
  readonly environment: ExecutionEnvironmentDescriptor;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const fingerprint = machineFingerprint(environment);
  const text = fingerprint === null ? "" : machineFingerprintText(fingerprint, messages);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy the fingerprint`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });
  if (fingerprint === null) return null;
  return (
    <SettingsRow
      {...setting("machine-fingerprint")}
      description={
        fingerprint.kind === "known" ? (
          <>
            <span className="block font-mono break-words select-text">{text}</span>
            {messages(MACHINE_FINGERPRINT_HELP)}
          </>
        ) : (
          text
        )
      }
      control={
        fingerprint.kind === "known" ? (
          <Button size="sm" variant="outline" onClick={() => copyToClipboard(text)}>
            {isCopied ? gt`Copied` : gt`Copy`}
          </Button>
        ) : undefined
      }
    />
  );
}
