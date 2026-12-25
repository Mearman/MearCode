import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

export function KeychainEncryptionSetting() {
  const gt = useGT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the setting the desktop app holds, over IPC
  useEffect(() => {
    void window.desktopBridge?.getKeychainEncryption?.().then(setEnabled);
  }, []);

  if (enabled === null) return null;

  const change = async (next: boolean) => {
    const bridge = window.desktopBridge;
    if (!bridge?.setKeychainEncryption) return;
    const message = next
      ? gt`MearCode will restart and encrypt saved connections with the keychain.`
      : gt`MearCode will restart. Saved connections and sign-ins will be kept in a file that any program running as you can read. The keychain may ask for access one last time.`;
    if (!window.confirm(message)) return;
    setSaving(true);
    try {
      await bridge.setKeychainEncryption(next);
      setEnabled(next);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not change keychain encryption. Nothing was changed.`,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      title={gt`Encrypt saved connections with the keychain`}
      description={
        enabled
          ? gt`macOS may ask for keychain access, including after an update.`
          : gt`Saved connections and sign-ins are stored in a file that any program running as you can read.`
      }
      control={
        <Switch checked={enabled} disabled={saving} onCheckedChange={(next) => void change(next)} />
      }
    />
  );
}
