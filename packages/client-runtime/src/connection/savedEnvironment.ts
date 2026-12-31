import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Schema from "effect/Schema";

import type { AtomCommandResult } from "../state/runtime.ts";
import { ConnectionBlockedError, type SavedEnvironmentClaim } from "./model.ts";

/** What to do with an address that says it is a machine this device already saved. */
export type SavedEnvironmentChoice = "add-route" | "pair-again";

const isConnectionBlockedError = Schema.is(ConnectionBlockedError);

/**
 * The saved environment a refused pairing claims to be, or null for any other failure. The refusal
 * comes before the one-time code is sent, so the same input can be repeated with
 * `savedEnvironmentAnswer`.
 */
export function savedEnvironmentClaim(error: unknown): SavedEnvironmentClaim | null {
  return isConnectionBlockedError(error) ? (error.savedEnvironment ?? null) : null;
}

/** What to add to the refused pairing input once the person has chosen. */
export function savedEnvironmentAnswer(
  claim: SavedEnvironmentClaim,
  choice: SavedEnvironmentChoice,
): { readonly expectedEnvironmentId: EnvironmentId; readonly replaceRefusedRoutes?: true } {
  return {
    expectedEnvironmentId: claim.environmentId,
    ...(choice === "pair-again" ? { replaceRefusedRoutes: true } : {}),
  };
}

/**
 * Runs `pair`, and when the address says it is a saved machine, `ask`s and runs it again with the
 * answer. Null when the person cancels; the one-time code is then still unused.
 */
export async function pairAskingAboutSaved<A, E>(
  pair: (
    answer: ReturnType<typeof savedEnvironmentAnswer> | Record<never, never>,
  ) => Promise<AtomCommandResult<A, E>>,
  ask: (claim: SavedEnvironmentClaim) => Promise<SavedEnvironmentChoice | null>,
): Promise<{
  readonly result: AtomCommandResult<A, E>;
  readonly answered: {
    readonly claim: SavedEnvironmentClaim;
    readonly choice: SavedEnvironmentChoice;
  } | null;
} | null> {
  const result = await pair({});
  const claim =
    result._tag === "Failure" ? savedEnvironmentClaim(Cause.squash(result.cause)) : null;
  if (claim === null) return { result, answered: null };
  const choice = await ask(claim);
  if (choice === null) return null;
  return { result: await pair(savedEnvironmentAnswer(claim, choice)), answered: { claim, choice } };
}

export interface SavedEnvironmentOfferText {
  readonly title: string;
  /** The address and the name it gives itself, since any address can claim to be the machine. */
  readonly claim: string;
  readonly choices: string;
  readonly addRoute: string;
  readonly pairAgain: string;
}

export function savedEnvironmentOfferText(
  claim: SavedEnvironmentClaim,
  resolve: M = mSource,
): SavedEnvironmentOfferText {
  const { address, label: environment, claimedLabel: name } = claim;
  return {
    title: resolve(msg`${{ environment }} is already saved`),
    claim:
      name === environment
        ? resolve(
            msg`${{ address }} says it is ${{ environment }}. Continue only if you trust this address.`,
          )
        : resolve(
            msg`${{ address }} calls itself ${{ name }} and says it is ${{ environment }}. Continue only if you trust this address.`,
          ),
    choices: resolve(
      msg(
        "Add it as another route to keep the saved pairing as it is. Pair again to also remove the routes where this device was refused.",
      ),
    ),
    addRoute: resolve(msg("Add as a route")),
    pairAgain: resolve(msg("Pair again")),
  };
}

/** The offer as a native alert. Closing it without a button, like Cancel, is a null choice. */
export function savedEnvironmentAlert(claim: SavedEnvironmentClaim, resolve: M = mSource) {
  const text = savedEnvironmentOfferText(claim, resolve);
  return {
    title: text.title,
    message: `${text.claim}\n\n${text.choices}`,
    buttons: [
      { label: resolve(msg("Cancel")), choice: null },
      { label: text.pairAgain, choice: "pair-again" },
      { label: text.addRoute, choice: "add-route" },
    ] satisfies ReadonlyArray<{
      readonly label: string;
      readonly choice: SavedEnvironmentChoice | null;
    }>,
  };
}

export function savedEnvironmentDoneText(
  claim: SavedEnvironmentClaim,
  choice: SavedEnvironmentChoice,
  resolve: M = mSource,
): { readonly title: string; readonly description: string } {
  const environment = claim.label;
  return choice === "add-route"
    ? {
        title: resolve(msg("Route added")),
        description: resolve(msg`${{ environment }} now has another way to connect.`),
      }
    : {
        title: resolve(msg("Paired again")),
        description: resolve(msg`${{ environment }} is paired at ${{ address: claim.address }}.`),
      };
}
