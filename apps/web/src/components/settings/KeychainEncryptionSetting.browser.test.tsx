import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { KeychainEncryptionSetting } from "./KeychainEncryptionSetting";

describe("KeychainEncryptionSetting", () => {
  it("asks before switching off, and says what the file exposes once off", async () => {
    const set = vi.fn(async () => {});
    window.desktopBridge = {
      getKeychainEncryption: async () => true,
      setKeychainEncryption: set,
    } as unknown as NonNullable<typeof window.desktopBridge>;
    using confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await using _screen = await render(<KeychainEncryptionSetting />);
    const toggle = page.getByRole("switch");

    await toggle.click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(set).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await toggle.click();
    await expect.poll(() => set.mock.calls).toEqual([[false]]);
    await expect
      .element(page.getByText("any program running as you can read", { exact: false }))
      .toBeVisible();
    delete window.desktopBridge;
  });
});
