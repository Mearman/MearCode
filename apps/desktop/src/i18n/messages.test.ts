import { msg } from "gt-i18n";
import { afterEach, assert, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

// A fork build defines its product name, which `@t3tools/shared/productName` reads on import.
const importForForkBuild = async () => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "MearCode");
  return await import("./messages.ts");
};

it("names a fork build in a message's text and shows each string value as passed", async () => {
  const { m } = await importForForkBuild();
  const upstream = "T3 Code";
  // `$$` and `$&` would be replacement patterns if a value were spliced in as a pattern string.
  const logDir = "/Users/alice/Library/Application Support/T3 Code/logs/$$/$&";
  assert.equal(
    m(msg`T3 Code is based on the ${{ upstream }} source code. Logs: ${{ logDir }}`),
    `MearCode is based on the T3 Code source code. Logs: ${logDir}`,
  );
  assert.equal(m(msg("Open T3 Code")), "Open MearCode");
});

it("keeps upstream's name in a fork build's unofficial-fork notice", async () => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "MearCode");
  const { unofficialForkNotice } = await import("../app/DesktopAppIdentity.ts");
  const notice = unofficialForkNotice("MearCode");
  assert.include(notice, "based on the T3 Code source code");
});

it("finds a translation of a message with values under the key GT hashes it to", async () => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "MearCode");
  const { unofficialForkNotice } = await import("../app/DesktopAppIdentity.ts");
  const { homeUnavailableMessage } = await import("../backend/DesktopHomeOwner.ts");
  const { setLocale } = await import("gt-i18n");
  await setLocale("de");
  try {
    assert.include(
      unofficialForkNotice("MearCode"),
      "Ein inoffizieller Fork auf Basis des Quellcodes von T3 Code.",
    );
    assert.include(
      homeUnavailableMessage({ reason: "pre-lock-server", owner: { pid: 4242, port: 3773 } }),
      "Ein MearCode-Server aus einer älteren Version (PID 4242, Port 3773)",
    );
  } finally {
    await setLocale("en");
  }
});
