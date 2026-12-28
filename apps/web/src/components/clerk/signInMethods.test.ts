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

// What decides which methods Clerk's dialog and profile offer.
const FORK_ELEMENTS = [
  "socialButtonsRoot",
  "dividerRow",
  "alternativeMethods",
  "alternativeMethodsBlockButton",
  "footerAction",
  "footerAction__alternativeMethods",
  "menuButton__connectedAccounts",
  "profileSection__connectedAccounts",
  "profileSection__passkeys",
  "profileSectionPrimaryButton__passkeys",
];

const PASSKEYS = {
  isSupported: () => true,
  isAutoFillSupported: async () => true,
  isPlatformAuthenticatorSupported: async () => true,
};

// What the clients take from Clerk that neither starts a sign-in nor adds a way to sign in.
const HARMLESS_EXPORTS = new Set([
  "clerkJSScriptUrl",
  "clerkUIScriptUrl",
  "getClerkInstance",
  "passkeys",
  "resourceCache",
  "tokenCache",
  "useAuth",
  "useClerk",
  "UserButton",
  "useUser",
]);

/** Everything in `source` that could show or start a sign-in without going through Clerk's dialog. */
function signInStarts(source: string): string[] {
  const taken = [
    ...source.matchAll(
      /\b(?:import|export)\s+(?!type\b)([^;"']*?)\s+from\s+["'](?:@clerk\/[^"']+|app-t3clerk)["']/g,
    ),
  ].flatMap(([, clause = ""]) =>
    clause
      .split(/[{},]/)
      .map((name) => name.trim())
      .filter((name) => name !== "" && !name.startsWith("type "))
      .map((name) => (name.startsWith("*") ? name : name.replace(/\s+as\s.*$/, ""))),
  );
  return [
    ...taken.filter((name) => !HARMLESS_EXPORTS.has(name)),
    ...[...source.matchAll(/\bimport\(\s*["']@clerk\//g)].map(() => "import()"),
    // `useClerk` reaches the sign-in resources only through its client.
    ...[...source.matchAll(/\bclient\??\.(signIn|signUp)\b/g)].map(([, name]) => `client.${name}`),
    ...[...source.matchAll(/\{[^{}]*\b(signIn|signUp)\b[^{}]*\}\s*=\s*\w+\??\.client\b/g)].map(
      ([, name]) => `client.${name}`,
    ),
    ...[...source.matchAll(/\.(redirectToSign\w+|mountSign\w+|openGoogleOneTap)\b/g)].map(
      ([, name]) => name ?? "",
    ),
  ];
}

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
      elements: Object.fromEntries(FORK_ELEMENTS.map((element) => [element, elements[element]])),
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
        elements: {
          socialButtonsRoot: "hidden",
          dividerRow: "hidden",
          // Never the list or every link to it: an account with a password starts on that, and
          // reaches the email code only through them.
          alternativeMethods: undefined,
          alternativeMethodsBlockButton: {
            '&:has([data-localization-key$="blockButton__passkey"])': { display: "none" },
          },
          footerAction: undefined,
          footerAction__alternativeMethods: {
            ".cl-signIn-emailCode &, .cl-userVerification-emailCode &": { display: "none" },
          },
          menuButton__connectedAccounts: "hidden",
          profileSection__connectedAccounts: {
            "&:not(:has(.cl-profileSectionItem))": { display: "none" },
            '& [data-localization-key$="actionLabel__connectionFailed"]': { display: "none" },
          },
          profileSection__passkeys: {
            "&:not(:has(.cl-profileSectionItem))": { display: "none" },
          },
          profileSectionPrimaryButton__passkeys: "hidden",
        },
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
      dialog: {
        elements: Object.fromEntries(FORK_ELEMENTS.map((element) => [element, undefined])),
        passkeys: [true, true, true],
      },
      desktop: true,
      browser: true,
    });
  });

  // The cases above cover every surface only while nothing else starts a sign-in.
  it("are the only places in the clients that start one", () => {
    const apps = NodePath.resolve(import.meta.dirname, "../../../..");
    const starts = ["web/src", "mobile/src", "mobile-nitro/src"].flatMap((root) =>
      NodeFS.readdirSync(NodePath.join(apps, root), { recursive: true })
        .map((file) => `${root}/${String(file).replaceAll("\\", "/")}`)
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
        .flatMap((file) => {
          const found = signInStarts(NodeFS.readFileSync(NodePath.join(apps, file), "utf8"));
          return found.length > 0 ? [[file, found] as const] : [];
        }),
    );
    expect(Object.fromEntries(starts)).toEqual({
      "web/src/components/clerk/BrowserManagedAuthShell.tsx": ["ClerkProvider"],
      "web/src/components/clerk/ElectronManagedAuthShell.tsx": ["ClerkProvider"],
      "web/src/components/onboarding/DesktopSignInStep.tsx": ["client.signIn", "client.signIn"],
      "mobile/src/features/cloud/AccountView.tsx": ["AuthView", "UserProfileView"],
      "mobile/src/features/cloud/CloudAuthProvider.tsx": ["ClerkProvider"],
      "mobile/src/features/cloud/EmailSignInForm.tsx": ["useSignIn", "useSignUp"],
      // Clerk's native sheet with every method: this client has no build of its own for a fork.
      "mobile-nitro/src/state/cloud.ts": ["T3Clerk"],
    });

    const source = (file: string) => NodeFS.readFileSync(NodePath.join(apps, file), "utf8");
    for (const shell of ["Browser", "Electron"]) {
      expect(source(`web/src/components/clerk/${shell}ManagedAuthShell.tsx`)).toMatch(
        /<ClerkProvider\b[^>]*\sappearance=\{clerkAppearance\}/,
      );
    }
    expect(source("web/src/components/clerk/ElectronManagedAuthShell.tsx")).toMatch(
      /<ClerkProvider\b[^>]*\spasskeys=\{offeredPasskeys\(passkeys\)\}/,
    );
    // Clerk's native screens offer every method, so a fork shows its own in their place.
    expect(source("mobile/src/features/cloud/AccountView.tsx")).toMatch(
      /FORK_PRODUCT_NAME !== undefined \? \(\s*shownSignedIn \? \(\s*<ForkAccountPage\b[^>]*\/>\s*\) : \(\s*<EmailSignInForm\b[^>]*\/>\s*\)\s*\) : shownSignedIn \? \(\s*<UserProfileView\b/,
    );
  });

  it.each([
    ['import * as Clerk from "@clerk/react";', ["* as Clerk"]],
    ['import Clerk, { useAuth } from "@clerk/clerk-js";', ["Clerk"]],
    ['const { SignIn } = await import("@clerk/react");', ["import()"]],
    ['export { SignInButton } from "@clerk/react";', ["SignInButton"]],
    ['import { useSSO as useLogin } from "@clerk/expo";', ["useSSO"]],
    ['await clerk.client?.signIn.sso({ strategy: "oauth_github" });', ["client.signIn"]],
    ["const { signUp } = clerk.client;", ["client.signUp"]],
    ["clerk.redirectToSignIn();", ["redirectToSignIn"]],
    ['import { useAuth, type SignInResource } from "@clerk/react";', []],
    ["clerk.openSignIn(props);", []],
  ])("are found in %s", (source, found) => {
    expect(signInStarts(source)).toEqual(found);
  });
});
