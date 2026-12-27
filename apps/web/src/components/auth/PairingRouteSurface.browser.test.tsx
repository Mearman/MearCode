import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ connect: vi.fn(), stripToken: vi.fn() }));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  peekPairingTokenFromUrl: () => null,
  stripPairingTokenFromUrl: state.stripToken,
  submitServerAuthCredential: () => Promise.resolve(),
}));
vi.mock("../../hostedPairing", () => ({
  readHostedPairingRequest: () => ({ host: "backend.example.com", token: "one-time", label: "" }),
}));

import { HostedPairingRouteSurface } from "./PairingRouteSurface";

it("sends a link's pairing token only after the user confirms the backend", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await expect.element(screen.getByText("https://backend.example.com")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Add backend" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "backend.example.com",
      pairingCode: "one-time",
      source: "pairing-link",
    }),
  );
});

it("keeps the link reloadable until the person answers for a saved machine", async () => {
  state.connect.mockReset();
  state.stripToken.mockReset();
  const refusal = new ConnectionBlockedError({
    reason: "configuration",
    detail: "Already saved",
    savedEnvironment: {
      environmentId: EnvironmentId.make("vm"),
      label: "Study Box",
      claimedLabel: "Renamed Box",
      address: "https://backend.example.com",
    },
  });
  state.connect
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(refusal)))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);
  await screen.getByRole("button", { name: "Add backend" }).click();

  await expect.element(screen.getByText(/calls itself Renamed Box/)).toBeVisible();
  expect(state.stripToken).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Pair again" }).click();
  await expect.element(screen.getByText("Backend paired")).toBeVisible();
  expect(state.connect).toHaveBeenCalledTimes(2);
  expect(state.connect).toHaveBeenLastCalledWith({
    host: "backend.example.com",
    pairingCode: "one-time",
    source: "pairing-link",
    expectedEnvironmentId: "vm",
    replaceRefusedRoutes: true,
  });
  expect(state.stripToken).toHaveBeenCalled();
});
