import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { meshIdentityFingerprint } from "@t3tools/shared/mesh/fingerprint";
import { mSource, msg, type M } from "gt-i18n";

export const MACHINE_FINGERPRINT_TITLE = msg("Machine fingerprint");
export const MACHINE_FINGERPRINT_HELP = msg`Compare it with what ${{ command: "mearcode environment fingerprint" }} shows on the machine. If its server uses another data folder, add ${{ flag: "--base-dir" }}.`;

export type MachineFingerprint =
  | { readonly kind: "known"; readonly fingerprint: string }
  | { readonly kind: "unavailable" };

/** Null for a server that has not looked for its key yet, or is from before there were keys. */
export function machineFingerprint(
  environment: Pick<ExecutionEnvironmentDescriptor, "identityKey" | "capabilities">,
): MachineFingerprint | null {
  const fingerprint =
    environment.identityKey === undefined
      ? undefined
      : meshIdentityFingerprint(environment.identityKey);
  if (fingerprint !== undefined) return { kind: "known", fingerprint };
  return environment.capabilities.machineIdentity === true ? { kind: "unavailable" } : null;
}

/**
 * The fingerprint's groups in two lines, for a screen too narrow for one. Each group keeps the
 * hyphen after it. Draw each as a text of its own, so that a line never ends inside one, and copy
 * the fingerprint itself.
 */
export function machineFingerprintLines(fingerprint: string): ReadonlyArray<ReadonlyArray<string>> {
  const groups = fingerprint.split(/(?<=-)/);
  const half = Math.ceil(groups.length / 2);
  return [groups.slice(0, half), groups.slice(half)];
}

export function machineFingerprintText(fingerprint: MachineFingerprint, resolve: M = mSource) {
  return fingerprint.kind === "known"
    ? fingerprint.fingerprint
    : resolve(msg("This machine has no identity key to show. Its server log says why."));
}
