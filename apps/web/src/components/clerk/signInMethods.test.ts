// oxlint-disable effecttsgo/node-builtin-import -- reads real source files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// Everything the account service can turn on, so a method is missing only when the build drops it.
const EVERY_METHOD = {
  __internal_environment: {
    userSettings: {
      authenticatableSocialStrategies: ["oauth_apple", "oauth_github", "oauth_google"],
      attributes: {
        email_address: { enabled: true, used_for_first_factor: true },
        passkey: { enabled: true, used_for_first_factor: true },
      },
    },
  },
};

const PASSKEYS = {
  isSupported: () => true,
  isAutoFillSupported: async () => true,
  isPlatformAuthenticatorSupported: async () => true,
};

/** What each sign-in surface of a build offers. A build's product name is read as modules load. */
async function surfacesOf(productName: string | undefined) {
  vi.resetModules();
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", productName);
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.com");
  const { availableMethods, likelyMethods, offeredPasskeys } = await import("./signInMethods");
  const { clerkAppearance } = await import("./clerkAppearance");
  const { hasCloudPublicConfig } = await import("../../cloud/publicConfig");
  const signsIn = (desktopBridge: object | undefined) => {
    vi.stubGlobal("window", { location: new URL("https://app.example.com/"), desktopBridge });
    return hasCloudPublicConfig();
  };
  const passkeys = offeredPasskeys(PASSKEYS);
  const elements: Readonly<Record<string, unknown>> = clerkAppearance.elements;
  return {
    firstRun: availableMethods(EVERY_METHOD, true),
    firstRunLoading: likelyMethods(true),
    dialog: {
      hidden: ["socialButtonsRoot", "dividerRow", "alternativeMethods"].filter(
        (element) => elements[element] === "hidden",
      ),
      passkeys: [
        passkeys.isSupported(),
        await passkeys.isAutoFillSupported(),
        await passkeys.isPlatformAuthenticatorSupported(),
      ],
    },
    desktop: signsIn({}),
    browser: signsIn(undefined),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("sign-in surfaces", () => {
  it("of a fork offer only the email code, and only in its desktop app", async () => {
    expect(await surfacesOf("Example Fork")).toEqual({
      firstRun: ["email"],
      firstRunLoading: ["email"],
      dialog: {
        hidden: ["socialButtonsRoot", "dividerRow", "alternativeMethods"],
        passkeys: [false, false, false],
      },
      desktop: true,
      browser: false,
    });
  });

  it("of upstream's build offer every method", async () => {
    expect(await surfacesOf(undefined)).toEqual({
      firstRun: ["github", "google", "email", "passkey"],
      firstRunLoading: ["github", "google", "email", "passkey"],
      dialog: { hidden: [], passkeys: [true, true, true] },
      desktop: true,
      browser: true,
    });
  });

  // The cases above cover every surface only while nothing else starts a sign-in.
  it("are the first-run page and Clerk's dialog", () => {
    const root = NodePath.resolve(import.meta.dirname, "../..");
    const sources = NodeFS.readdirSync(root, { recursive: true })
      .map((file) => String(file).replaceAll("\\", "/"))
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => ({ file, text: NodeFS.readFileSync(NodePath.join(root, file), "utf8") }));
    const matching = (pattern: RegExp) =>
      sources
        .filter(({ text }) => pattern.test(text))
        .map(({ file }) => file)
        .toSorted();
    const shells = [
      "components/clerk/BrowserManagedAuthShell.tsx",
      "components/clerk/ElectronManagedAuthShell.tsx",
    ];

    expect(matching(/<ClerkProvider\b/)).toEqual(shells);
    expect(matching(/<ClerkProvider\b[^>]*\sappearance=\{clerkAppearance\}/)).toEqual(shells);
    expect(matching(/<ClerkProvider\b[^>]*\spasskeys=\{offeredPasskeys\(passkeys\)\}/)).toEqual([
      "components/clerk/ElectronManagedAuthShell.tsx",
    ]);
    expect(matching(/\bauthenticateWith(?:Redirect|Popup|Passkey)\b|\bopenGoogleOneTap\b/)).toEqual(
      ["components/onboarding/DesktopSignInStep.tsx"],
    );
    expect(
      matching(
        /import \{[^}]*\b(?:SignIn|SignUp|useSignIn|useSignUp|GoogleOneTap)\w*\b[^}]*\} from "@clerk\//,
      ),
    ).toEqual([]);
  });
});
