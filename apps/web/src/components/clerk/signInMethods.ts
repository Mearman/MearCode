import type { Clerk } from "@clerk/clerk-js";
import { IS_FORK_PRODUCT } from "@t3tools/shared/productName";

export type SignInMethod = "github" | "google" | "email" | "passkey";

// IsomorphicClerk forwards clerk-js's environment getter, but @clerk/react leaves it untyped.
function hasEnvironment(clerk: object): clerk is Pick<Clerk, "__internal_environment"> {
  return "__internal_environment" in clerk;
}

/** The methods this Clerk instance turns on and this window can finish, in display order. */
export function availableMethods(clerk: object, passkeysSupported: boolean): SignInMethod[] {
  const settings = hasEnvironment(clerk) ? clerk.__internal_environment?.userSettings : undefined;
  if (!settings) return [];
  const social = settings.authenticatableSocialStrategies;
  const firstFactor = (attribute: "email_address" | "passkey") =>
    settings.attributes[attribute]?.enabled === true &&
    settings.attributes[attribute].used_for_first_factor;
  const methods: SignInMethod[] = [];
  // A fork can finish neither a provider nor a passkey sign-in (clerkAppearance.ts says why).
  if (IS_FORK_PRODUCT) return firstFactor("email_address") ? ["email"] : methods;
  if (social.includes("oauth_github")) methods.push("github");
  if (social.includes("oauth_google")) methods.push("google");
  if (firstFactor("email_address")) methods.push("email");
  // Linux Electron on the app's own scheme has neither renderer WebAuthn nor the native bridge.
  if (firstFactor("passkey") && passkeysSupported) methods.push("passkey");
  return methods;
}

/**
 * What a loading page shows as disabled rows. Every available method is in this list, so rows
 * can only go away when Clerk loads and Skip never moves down onto a sign-in row.
 */
export function likelyMethods(passkeysSupported: boolean): SignInMethod[] {
  if (IS_FORK_PRODUCT) return ["email"];
  return passkeysSupported
    ? ["github", "google", "email", "passkey"]
    : ["github", "google", "email"];
}

/**
 * The passkey support Clerk's dialog is told about. A fork has to say it has none: without the
 * `passkeys` prop Clerk asks the browser, which reports support the app cannot use.
 */
export function offeredPasskeys<
  Passkeys extends {
    readonly isSupported: () => boolean;
    readonly isAutoFillSupported: () => Promise<boolean>;
    readonly isPlatformAuthenticatorSupported: () => Promise<boolean>;
  },
>(passkeys: Passkeys) {
  if (!IS_FORK_PRODUCT) return passkeys;
  return {
    ...passkeys,
    isSupported: () => false,
    isAutoFillSupported: async () => false,
    isPlatformAuthenticatorSupported: async () => false,
  };
}
