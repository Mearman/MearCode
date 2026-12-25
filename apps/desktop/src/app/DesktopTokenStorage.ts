// oxlint-disable effecttsgo/node-builtin-import -- Clerk calls this storage outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { TokenStorage } from "@clerk/electron";
import * as Schema from "effect/Schema";

const decodeObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeObject = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

function readObject(file: string): Record<string, unknown> {
  try {
    return decodeObject(NodeFS.readFileSync(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

// electron-store nests a key at each dot, so a key is the path to a string.
function tokensOf(object: object, prefix = ""): Array<readonly [key: string, stored: string]> {
  return Object.entries(object).flatMap(([name, value]) => {
    if (typeof value === "string") return [[`${prefix}${name}`, value] as const];
    return typeof value === "object" && value !== null ? tokensOf(value, `${prefix}${name}.`) : [];
  });
}

export interface DesktopTokenStorage extends TokenStorage {
  /**
   * Reads every keychain-encrypted token, throwing if one cannot be read, and returns the step
   * that stores them plain. Nothing changes until that step runs.
   */
  readonly prepareUnprotect: () => Promise<() => void>;
  /** Moves plain tokens back under the keychain, keeping each one until it reads back. */
  readonly protect: () => Promise<void>;
}

/**
 * Clerk's tokens, under the keychain through `keychain` or in a file only the user can read.
 * Reads follow where a token is, so one is found whichever way the setting points.
 */
export function makeDesktopTokenStorage(input: {
  readonly directory: string;
  readonly keychain: TokenStorage;
  readonly usesKeychain: () => boolean;
}): DesktopTokenStorage {
  const protectedFile = NodePath.join(input.directory, "clerk-tokens.json");
  const plainFile = NodePath.join(input.directory, "clerk-tokens-plain.json");

  const readPlain = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(readObject(plainFile)).flatMap(([key, value]) =>
        typeof value === "string" ? [[key, value]] : [],
      ),
    );
  const writePlain = (tokens: Record<string, string>) => {
    NodeFS.mkdirSync(input.directory, { recursive: true });
    const temporary = `${plainFile}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, encodeObject(tokens), { mode: 0o600 });
    NodeFS.renameSync(temporary, plainFile);
  };
  // Tokens saved between reading the keychain and writing them out plain.
  let savedMeanwhile: Record<string, string> | null = null;
  // The keychain storage holds a token in memory when it cannot save it, so only the file says.
  const isSaved = (key: string) =>
    tokensOf(readObject(protectedFile)).some(
      ([name, stored]) => name === key && stored.startsWith("enc:"),
    );
  const removePlain = (key: string) => {
    const { [key]: removed, ...rest } = readPlain();
    if (removed !== undefined) writePlain(rest);
  };

  return {
    getItem: async (key) => {
      const plain = readPlain()[key];
      if (plain !== undefined) return plain;
      return input.usesKeychain() ? input.keychain.getItem(key) : null;
    },
    setItem: async (key, value) => {
      if (!input.usesKeychain()) {
        writePlain({ ...readPlain(), [key]: value });
        return;
      }
      await input.keychain.setItem(key, value);
      if (savedMeanwhile) savedMeanwhile[key] = value;
      if (isSaved(key)) removePlain(key);
    },
    removeItem: async (key) => {
      removePlain(key);
      await input.keychain.removeItem(key);
    },
    prepareUnprotect: async () => {
      const keys = tokensOf(readObject(protectedFile)).map(([key]) => key);
      const tokens = readPlain();
      savedMeanwhile = {};
      for (const key of keys) {
        const value = await input.keychain.getItem(key);
        if (value === null) throw new Error("A saved sign-in could not be read from the keychain.");
        tokens[key] = value;
      }
      return () => {
        writePlain({ ...tokens, ...savedMeanwhile });
        savedMeanwhile = null;
        NodeFS.rmSync(protectedFile, { force: true });
      };
    },
    protect: async () => {
      for (const [key, value] of Object.entries(readPlain())) {
        await input.keychain.setItem(key, value);
        if (isSaved(key) && (await input.keychain.getItem(key)) === value) removePlain(key);
      }
      if (Object.keys(readPlain()).length === 0) NodeFS.rmSync(plainFile, { force: true });
    },
  };
}
