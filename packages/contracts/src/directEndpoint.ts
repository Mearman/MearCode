import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** tailnet means this machine's Tailscale interface; other private addresses are lan. */
export const ServerDirectEndpointKind = Schema.Literals(["lan", "tailnet"]);
export type ServerDirectEndpointKind = typeof ServerDirectEndpointKind.Type;

export const ServerDirectEndpoint = Schema.Struct({
  kind: ServerDirectEndpointKind,
  httpBaseUrl: TrimmedNonEmptyString,
});
export type ServerDirectEndpoint = typeof ServerDirectEndpoint.Type;

/** A bare https origin, such as `https://host.local:43774/`: clients key learned routes by origin and probe `/.well-known/t3/environment` from it, so a path, query or credential cannot survive, and plain http is refused because a client paired over TLS refuses it anyway and it would carry tokens in clear. */
const HttpsOrigin = TrimmedNonEmptyString.check(
  Schema.makeFilter(
    (value) => {
      // React Native's URL has no `canParse`.
      try {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          url.username === "" &&
          url.password === "" &&
          url.pathname === "/" &&
          url.search === "" &&
          url.hash === ""
        );
      } catch {
        return false;
      }
    },
    { expected: "an https origin" },
  ),
);

/** An endpoint the server's owner says reaches it, such as a TLS reverse proxy in front of it. */
export const AdvertisedDirectEndpoint = Schema.Struct({
  kind: ServerDirectEndpointKind,
  httpBaseUrl: HttpsOrigin,
});
export type AdvertisedDirectEndpoint = typeof AdvertisedDirectEndpoint.Type;
