import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";

const electronSafeStorageErrorFields = {
  cause: Schema.Defect(),
};

export class ElectronSafeStorageAvailabilityError extends Schema.TaggedError<ElectronSafeStorageAvailabilityError>()(
  "ElectronSafeStorageAvailabilityError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to check encryption availability.";
  }
}

export class ElectronSafeStorageEncryptError extends Schema.TaggedError<ElectronSafeStorageEncryptError>()(
  "ElectronSafeStorageEncryptError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to encrypt a string.";
  }
}

export class ElectronSafeStorageDecryptError extends Schema.TaggedError<ElectronSafeStorageDecryptError>()(
  "ElectronSafeStorageDecryptError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to decrypt a string.";
  }
}

// The keychain's own ciphertext starts with "v10", so this cannot be mistaken for it.
const PLAIN_PREFIX = "plain1:";

export const isPlainSecret = (bytes: Uint8Array): boolean =>
  Buffer.from(bytes.subarray(0, PLAIN_PREFIX.length)).toString("utf8") === PLAIN_PREFIX;

export class ElectronSafeStorage extends Context.Service<
  ElectronSafeStorage,
  {
    readonly isEncryptionAvailable: Effect.Effect<boolean, ElectronSafeStorageAvailabilityError>;
    readonly encryptString: (
      value: string,
    ) => Effect.Effect<Uint8Array, ElectronSafeStorageEncryptError>;
    readonly decryptString: (
      value: Uint8Array,
    ) => Effect.Effect<string, ElectronSafeStorageDecryptError>;
    readonly selectedStorageBackend: Effect.Effect<Option.Option<string>>;
    /**
     * Off, `encryptString` only marks the text as plain and nothing here reaches the keychain.
     * `decryptString` reads plain text in either mode.
     */
    readonly setKeychainEncryption: (enabled: boolean) => Effect.Effect<void>;
    readonly usesKeychain: () => boolean;
  }
>()("@t3tools/desktop/electron/ElectronSafeStorage") {}

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  let keychain = true;

  return ElectronSafeStorage.of({
    setKeychainEncryption: Effect.fn("ElectronSafeStorage.setKeychainEncryption")(
      function (enabled) {
        return Effect.sync(() => {
          keychain = enabled;
        });
      },
    ),
    usesKeychain: () => keychain,
    isEncryptionAvailable: Effect.try({
      try: () => !keychain || Electron.safeStorage.isEncryptionAvailable(),
      catch: (cause) => new ElectronSafeStorageAvailabilityError({ cause }),
    }),
    encryptString: Effect.fn("ElectronSafeStorage.encryptString")(function (value) {
      return Effect.try({
        try: () =>
          keychain ? Electron.safeStorage.encryptString(value) : Buffer.from(PLAIN_PREFIX + value),
        catch: (cause) => new ElectronSafeStorageEncryptError({ cause }),
      });
    }),
    decryptString: Effect.fn("ElectronSafeStorage.decryptString")(function (value) {
      return Effect.try({
        try: () => {
          const bytes = Buffer.from(value);
          if (isPlainSecret(bytes)) return bytes.subarray(PLAIN_PREFIX.length).toString("utf8");
          if (!keychain) throw new Error("Keychain encryption is off.");
          return Electron.safeStorage.decryptString(bytes);
        },
        catch: (cause) => new ElectronSafeStorageDecryptError({ cause }),
      });
    }),
    selectedStorageBackend: Effect.sync(() => {
      if (platform !== "linux") {
        return Option.none();
      }
      try {
        return Option.fromNullishOr(Electron.safeStorage.getSelectedStorageBackend());
      } catch {
        return Option.none();
      }
    }),
  });
});

export const layer = Layer.effect(ElectronSafeStorage, make);
