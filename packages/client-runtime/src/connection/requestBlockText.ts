import { type M, msg } from "gt-i18n";

import type { MarkedText } from "../errors/translatable.ts";
import type { RequestBlock, RequestBlockCause } from "../rpc/requestBlock.ts";

const INSPECT_CERTIFICATE = msg(
  "Open the address in a browser on this device to see what is wrong with its certificate. It may be self-signed, expired or made out to another name.",
);
const CHECK_CERTIFICATE_IN_BROWSER = msg(
  "Open the address in this browser. If it warns about the certificate, pair again with an address whose certificate it trusts.",
);
const ALLOW_ON_MAC = msg(
  "If the other machine is on, open System Settings > Privacy & Security > Local Network on this Mac and turn T3 Code on. If it is already on, turn it off and on again.",
);
const ALLOW_ON_IOS = msg(
  "Open Settings > Privacy & Security > Local Network on this device and turn T3 Code on. If it is already on, turn it off and on again.",
);
const ALLOW_BROWSER = msg(
  "If the other machine is on, allow this browser to use the local network, in its settings for this site and, on a Mac, in System Settings > Privacy & Security > Local Network.",
);

export function requestBlockHeadline(
  cause: RequestBlockCause,
  host: string,
  relayPath: boolean,
  resolve: M,
): string {
  switch (cause) {
    case "certificate_untrusted":
      return relayPath
        ? resolve(msg`This device does not trust the certificate of ${{ host }}'s tunnel`)
        : resolve(msg`This device does not trust ${{ host }}'s certificate`);
    case "certificate_possible":
      return resolve(
        msg`${{ host }} did not answer, or this browser does not trust its certificate`,
      );
    case "local_network_macos":
      return resolve(
        msg`${{ host }} did not answer, or macOS may be blocking T3 Code from your local network`,
      );
    case "local_network_ios":
      return resolve(msg`T3 Code may not be allowed to reach ${{ host }} on your local network`);
    case "local_network_browser":
      return resolve(
        msg`${{ host }} did not answer, or this browser is not allowed to use your local network`,
      );
  }
}

export function requestBlockSteps(
  cause: RequestBlockCause,
  host: string,
  relayPath: boolean,
  resolve: M,
): string[] {
  switch (cause) {
    case "certificate_untrusted":
      return relayPath
        ? [
            resolve(
              msg(
                "A company proxy, VPN or antivirus may be replacing certificates on this network. Try another network, or ask whoever runs it.",
              ),
            ),
          ]
        : [
            resolve(INSPECT_CERTIFICATE),
            resolve(
              msg(
                "Give that address a certificate this device trusts, or pair again with an address that has one, such as Tailscale HTTPS.",
              ),
            ),
          ];
    case "certificate_possible":
      return [
        resolve(msg`Make sure T3 Code is running on ${{ host }}.`),
        resolve(CHECK_CERTIFICATE_IN_BROWSER),
      ];
    case "local_network_macos":
      return [resolve(msg`Make sure T3 Code is running on ${{ host }}.`), resolve(ALLOW_ON_MAC)];
    case "local_network_ios":
      return [resolve(ALLOW_ON_IOS)];
    case "local_network_browser":
      return [resolve(msg`Make sure T3 Code is running on ${{ host }}.`), resolve(ALLOW_BROWSER)];
  }
}

/** The same for the device as a whole, where no one machine is meant. */
export function localNetworkText(
  cause: Extract<RequestBlockCause, `local_network_${string}`>,
  resolve: M,
): { readonly title: string; readonly fix: string } {
  switch (cause) {
    case "local_network_macos":
      return {
        title: resolve(msg("macOS may be blocking T3 Code from your local network")),
        fix: resolve(ALLOW_ON_MAC),
      };
    case "local_network_ios":
      return {
        title: resolve(msg("T3 Code may not be allowed to use your local network")),
        fix: resolve(ALLOW_ON_IOS),
      };
    case "local_network_browser":
      return {
        title: resolve(msg("This browser does not let T3 Code use your local network")),
        fix: resolve(ALLOW_BROWSER),
      };
  }
}

/** The cause with its fix, for places that show only an error's text, such as pairing. */
export function requestBlockDetail({ cause, address }: RequestBlock): MarkedText {
  switch (cause) {
    case "certificate_untrusted":
      return [
        msg`This device does not trust the certificate of ${{ address }}.`,
        INSPECT_CERTIFICATE,
      ];
    case "certificate_possible":
      return [
        msg`${{ address }} did not answer, or this browser does not trust its certificate.`,
        CHECK_CERTIFICATE_IN_BROWSER,
      ];
    case "local_network_macos":
      return [
        msg`${{ address }} did not answer, or macOS may be blocking T3 Code from your local network.`,
        ALLOW_ON_MAC,
      ];
    case "local_network_ios":
      return [
        msg`T3 Code may not be allowed to reach ${{ address }} on your local network.`,
        ALLOW_ON_IOS,
      ];
    case "local_network_browser":
      return [
        msg`${{ address }} did not answer, or this browser is not allowed to use your local network.`,
        ALLOW_BROWSER,
      ];
  }
}
