import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { meshIdentityFingerprint } from "@t3tools/shared/mesh/fingerprint";
import { mSource, msg, type M } from "gt-i18n";

export const MACHINE_FINGERPRINT_TITLE = msg("Machine fingerprint");
export const MACHINE_FINGERPRINT_HELP = msg`Compare it with what ${{ command: "mearcode environment fingerprint" }} shows on the machine.`;

export type MachineFingerprint =
  | { readonly kind: "known"; readonly fingerprint: string }
  | { readonly kind: "unreadable" };

/** Null for a server from before identity keys, which has nothing to show and no fault. */
export function machineFingerprint(
  environment: Pick<ExecutionEnvironmentDescriptor, "identityKey" | "capabilities">,
): MachineFingerprint | null {
  const fingerprint =
    environment.identityKey === undefined
      ? undefined
      : meshIdentityFingerprint(environment.identityKey);
  if (fingerprint !== undefined) return { kind: "known", fingerprint };
  return environment.capabilities.machineIdentity === true ? { kind: "unreadable" } : null;
}

export function machineFingerprintText(fingerprint: MachineFingerprint, resolve: M = mSource) {
  return fingerprint.kind === "known"
    ? fingerprint.fingerprint
    : resolve(msg("This machine could not read its identity key. Its server log says why."));
}
