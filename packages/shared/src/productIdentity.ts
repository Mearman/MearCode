/**
 * The names an install claims on a machine. Two products that share any of them cannot run side
 * by side, so every one is derived here from the build's product name. Upstream's build keeps
 * upstream's values exactly. Names both sides of a connection speak (`/.well-known/t3`, the
 * window origin `t3code://app`, `T3CODE_*` variables) are protocol, not identity, and do not move.
 */
import { IS_FORK_PRODUCT, PRODUCT_NAME } from "./productName.ts";

// `fork` is a parameter so that this module never names upstream's product, which a fork's bundle
// may name only once.
export function productIdentity(productName: string, fork: boolean) {
  const upstream = !fork;
  const compactName = productName.replace(/[^A-Za-z0-9]+/g, "");
  const slug = upstream ? "t3code" : compactName.toLowerCase();
  return {
    /** The data folder under the home directory. */
    homeDirName: upstream ? ".t3" : `.${slug}`,
    /** The command installed on `PATH`. The executable inside a release archive stays `t3`. */
    command: upstream ? "t3" : slug,
    /** The URL scheme registered with the operating system. */
    linkScheme: slug,
    /** The folder used under XDG, cache and `LOCALAPPDATA` roots, and the service's name. */
    slug,
    launchdServiceLabel: upstream ? "com.t3tools.t3code.service" : `${slug}.service`,
    /** The desktop app's Chromium profile folder, which also scopes its single-instance lock. */
    desktopProfile: upstream ? "t3code-v2" : slug,
    desktopDevProfile: `${slug}-dev`,
    /** Profiles of earlier releases to adopt. A fork has none: they belong to upstream. */
    legacyProfiles: upstream ? ["T3 Code (Alpha)", "t3code"] : [],
    linuxDesktopEntry: upstream ? "com.t3tools.T3Code" : `fork.${slug}.${compactName}`,
  } as const;
}

export const PRODUCT_IDENTITY = productIdentity(PRODUCT_NAME, IS_FORK_PRODUCT);

/** The scheme the operating system routes to this build. The window itself stays on `t3code:`. */
export const appLinkScheme = (isDevelopment: boolean): string =>
  isDevelopment ? `${PRODUCT_IDENTITY.linkScheme}-dev` : PRODUCT_IDENTITY.linkScheme;

/** A link this build reads: its own scheme or upstream's, on any channel. */
export const APP_LINK_PROTOCOL = new RegExp(
  `^(?:t3code|${PRODUCT_IDENTITY.linkScheme})(?:-[a-z]+)?:$`,
);
