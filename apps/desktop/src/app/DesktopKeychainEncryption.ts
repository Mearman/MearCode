import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";

export class DesktopKeychainTokenError extends Schema.TaggedError<DesktopKeychainTokenError>()(
  "DesktopKeychainTokenError",
  { operation: Schema.Literals(["read", "write"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not ${this.operation} the saved sign-in while changing keychain encryption.`;
  }
}

const tokenStep = <A>(operation: "read" | "write", run: () => A | Promise<A>) =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) => new DesktopKeychainTokenError({ operation, cause }),
  });

/**
 * Saves the setting and converts what is stored, returning whether it changed. The app must
 * then relaunch, because Chromium picks its keychain before it is ready.
 */
export const setKeychainEncryption = Effect.fn("desktop.keychainEncryption.set")(function* (
  enabled: boolean,
) {
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  if ((yield* settings.get).keychainEncryption === enabled) return false;
  if (enabled) {
    // This process holds the mock keychain, so the next launch does the encrypting.
    yield* settings.setKeychainEncryption(true);
    return true;
  }
  const clerk = yield* DesktopClerk.DesktopClerk;
  const catalog = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  // Every keychain read comes before the first write, so a refusal changes nothing.
  const writeTokens = yield* tokenStep("read", () => clerk.tokenStorage().prepareUnprotect());
  yield* catalog.unprotect;
  yield* tokenStep("write", writeTokens);
  yield* settings
    .setKeychainEncryption(false)
    .pipe(Effect.tapError(() => safeStorage.setKeychainEncryption(true)));
  return true;
});

/** Puts plain data back under the keychain at launch, after the setting is switched on. */
export const protectStoredSecrets = Effect.gen(function* () {
  const clerk = yield* DesktopClerk.DesktopClerk;
  const catalog = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  yield* catalog.protect;
  yield* tokenStep("write", () => clerk.tokenStorage().protect());
}).pipe(
  // The data stays readable where it is, and the next launch tries again.
  Effect.catch((error) =>
    Effect.logWarning("Could not encrypt stored connections with the keychain.", { error }),
  ),
);
