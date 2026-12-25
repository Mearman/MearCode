// oxlint-disable effecttsgo/node-builtin-import -- The storage under test reads and writes real files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { makeDesktopTokenStorage } from "./DesktopTokenStorage.ts";

function setup() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-tokens-"));
  const protectedFile = NodePath.join(directory, "clerk-tokens.json");
  const state = { uses: true, refuses: false, calls: 0 };
  const read = (): Record<string, string> =>
    NodeFS.existsSync(protectedFile) ? JSON.parse(NodeFS.readFileSync(protectedFile, "utf8")) : {};
  const storage = makeDesktopTokenStorage({
    directory,
    usesKeychain: () => state.uses,
    // Like Clerk's: a refusal reads as null and leaves a save only in memory.
    keychain: {
      getItem: async (key) => {
        state.calls += 1;
        return state.refuses ? null : (read()[key]?.slice("enc:".length) ?? null);
      },
      setItem: async (key, value) => {
        state.calls += 1;
        if (state.refuses) return;
        NodeFS.writeFileSync(protectedFile, JSON.stringify({ ...read(), [key]: `enc:${value}` }));
      },
      removeItem: async (key) => {
        const { [key]: _removed, ...rest } = read();
        NodeFS.writeFileSync(protectedFile, JSON.stringify(rest));
      },
    },
  });
  const unprotect = async () => (await storage.prepareUnprotect())();
  return { directory, protectedFile, state, storage, unprotect };
}

describe("desktop token storage", () => {
  it("moves tokens out of the keychain and back without touching it while off", async () => {
    const { directory, protectedFile, state, storage, unprotect } = setup();
    await storage.setItem("session", "one");
    await storage.setItem("client", "two");

    await unprotect();
    state.uses = false;
    state.calls = 0;
    expect(await storage.getItem("session")).toBe("one");
    expect(await storage.getItem("missing")).toBeNull();
    await storage.setItem("client", "three");
    expect(state.calls).toBe(0);
    expect(NodeFS.existsSync(protectedFile)).toBe(false);
    const plain = NodePath.join(directory, "clerk-tokens-plain.json");
    expect(NodeFS.statSync(plain).mode & 0o777).toBe(0o600);

    state.uses = true;
    await storage.protect();
    expect(NodeFS.existsSync(plain)).toBe(false);
    expect(await storage.getItem("session")).toBe("one");
    expect(await storage.getItem("client")).toBe("three");
  });

  it("changes nothing when the keychain refuses a read", async () => {
    const { protectedFile, state, storage, unprotect } = setup();
    await storage.setItem("session", "one");
    const before = NodeFS.readFileSync(protectedFile, "utf8");
    state.refuses = true;

    await expect(unprotect()).rejects.toThrow("could not be read");
    expect(NodeFS.readFileSync(protectedFile, "utf8")).toBe(before);
  });

  it("keeps the plain token when the keychain cannot save it", async () => {
    const { state, storage, unprotect } = setup();
    await storage.setItem("session", "one");
    await unprotect();
    state.refuses = true;

    await storage.protect();
    expect(await storage.getItem("session")).toBe("one");
  });
});
