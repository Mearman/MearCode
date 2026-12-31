import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { ToastProvider } from "../ui/toast";

const mocks = vi.hoisted(() => ({
  connectSshEnvironment: vi.fn<(input: unknown) => Promise<AtomCommandResult<void, Error>>>(
    async () => AsyncResult.success(undefined),
  ),
  connectPairing: vi.fn<(input: unknown) => Promise<AtomCommandResult<void, Error>>>(async () =>
    AsyncResult.success(undefined),
  ),
  refresh: () => {},
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectSshEnvironment: mocks.connectSshEnvironment as never,
  connectPairing: mocks.connectPairing as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: [],
    isPending: false,
    error: null,
    refresh: mocks.refresh,
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useRelayEnvironmentDiscovery: (() => ({ environments: new Map() })) as never,
}));
vi.mock(import("~/state/server"), async (original) => ({
  ...(await original()),
  primaryServerKeybindingsAtom: Atom.make([]) as never,
}));

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { AddEnvironmentDialog } from "./AddEnvironmentDialog";

function Owner({ prefill = null }: { readonly prefill?: AddEnvironmentPrefill | null }) {
  const [open, setOpen] = useState(prefill !== null);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppAtomRegistryProvider>
      <AddEnvironmentDialog
        open={open}
        prefill={prefill}
        routeTarget={null}
        error={error}
        savedEnvironments={[]}
        onOpenChange={setOpen}
        onErrorChange={setError}
      />
    </AppAtomRegistryProvider>
  );
}

function setup() {
  mocks.connectSshEnvironment.mockClear();
  mocks.connectPairing.mockClear();
  return stubGlobal("desktopBridge", {});
}

const remoteCard = () => page.getByRole("button", { name: /Remote link/ });
const sshCard = () => page.getByRole("button", { name: /^SSH/ });

async function openDialogOnSsh() {
  await userEvent.click(page.getByRole("button", { name: "Add environment" }));
  await userEvent.click(sshCard());
  await expect.element(sshCard()).toHaveAttribute("aria-pressed", "true");
}

async function expectDefaultModeAfterReopen() {
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Add environment" }));
  await expect.element(remoteCard()).toHaveAttribute("aria-pressed", "true");
  await expect.element(sshCard()).toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByPlaceholder("backend.example.com")).toBeInTheDocument();
}

describe("AddEnvironmentDialog", () => {
  it("pairs with a machine chosen elsewhere only if it answers as that machine", async () => {
    using _bridge = setup();
    const vm = EnvironmentId.make("vm");
    await using _screen = await render(
      <Owner prefill={{ environmentId: vm, label: "vm", host: "vm.example.ts.net" }} />,
    );

    await userEvent.fill(page.getByPlaceholder("PAIRCODE"), "PAIRCODE");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await vi.waitFor(() => expect(mocks.connectPairing).toHaveBeenCalledOnce());
    expect(mocks.connectPairing.mock.calls[0]![0]).toMatchObject({ expectedEnvironmentId: vm });
    // Nobody typed the prefilled address.
    expect(mocks.connectPairing.mock.calls[0]![0]).not.toHaveProperty("source");
  });

  it.each([
    ["typed", "vm.example.ts.net"],
    ["pairing-link", "https://vm.example.ts.net/pair#token=PAIRCODE"],
  ])("records an address as %s", async (source, entered) => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);
    await userEvent.click(page.getByRole("button", { name: "Add environment" }));

    await userEvent.fill(page.getByPlaceholder("backend.example.com"), entered);
    await userEvent.fill(page.getByPlaceholder("PAIRCODE"), "PAIRCODE");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await vi.waitFor(() => expect(mocks.connectPairing).toHaveBeenCalledOnce());
    expect(mocks.connectPairing.mock.calls[0]![0]).toMatchObject({ source });
  });

  it.each([
    ["Add as a route", {}],
    ["Pair again", { replaceRefusedRoutes: true }],
  ])("repeats a pairing refused for a saved machine after %s", async (button, answer) => {
    using _bridge = setup();
    const environmentId = EnvironmentId.make("vm");
    mocks.connectPairing.mockResolvedValueOnce(
      AsyncResult.failure(
        Cause.fail(
          new ConnectionBlockedError({
            reason: "configuration",
            detail: "Already saved",
            savedEnvironment: {
              environmentId,
              label: "Study Box",
              claimedLabel: "Renamed Box",
              address: "https://vm.example.ts.net",
            },
          }),
        ),
      ),
    );
    await using _screen = await render(<Owner />);
    await userEvent.click(page.getByRole("button", { name: "Add environment" }));
    await userEvent.fill(
      page.getByPlaceholder("backend.example.com"),
      "https://vm.example.ts.net/pair#token=PAIRCODE",
    );
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await expect
      .element(page.getByText(/https:\/\/vm\.example\.ts\.net calls itself Renamed Box/))
      .toBeVisible();
    expect(mocks.connectPairing).toHaveBeenCalledOnce();
    await userEvent.click(page.getByRole("button", { name: button }));

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    const [refused, repeated] = mocks.connectPairing.mock.calls.map(([input]) => input);
    expect(repeated).toEqual({
      ...(refused as object),
      expectedEnvironmentId: environmentId,
      ...answer,
    });
  });

  it("connects over SSH to a machine chosen elsewhere only if it answers as that machine", async () => {
    using _bridge = setup();
    const vm = EnvironmentId.make("vm");
    await using _screen = await render(
      <Owner prefill={{ environmentId: vm, label: "vm", host: "vm.example.ts.net" }} />,
    );

    await userEvent.click(sshCard());
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await vi.waitFor(() => expect(mocks.connectSshEnvironment).toHaveBeenCalledOnce());
    expect(mocks.connectSshEnvironment.mock.calls[0]![0]).toMatchObject({
      expectedEnvironmentId: vm,
    });
  });

  it("repeats an SSH setup refused for a saved machine with the answer", async () => {
    using _bridge = setup();
    const environmentId = EnvironmentId.make("vm");
    mocks.connectSshEnvironment.mockResolvedValueOnce(
      AsyncResult.failure(
        Cause.fail(
          new ConnectionBlockedError({
            reason: "configuration",
            detail: "Already saved",
            savedEnvironment: {
              environmentId,
              label: "Study Box",
              claimedLabel: "Study Box",
              address: "devbox",
            },
          }),
        ),
      ),
    );
    await using _screen = await render(<Owner />);
    await openDialogOnSsh();
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await expect.element(page.getByText(/devbox says it is Study Box/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Add as a route" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    const [refused, repeated] = mocks.connectSshEnvironment.mock.calls.map(([input]) => input);
    expect(repeated).toEqual({ ...(refused as object), expectedEnvironmentId: environmentId });
  });

  it("reopens on Remote link after adding an SSH environment", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);

    await openDialogOnSsh();
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );
    expect(mocks.connectSshEnvironment).toHaveBeenCalledOnce();

    await expectDefaultModeAfterReopen();
  });

  it("leaves the form usable after closing it on a slow SSH attempt, and reports how that ends", async () => {
    using _bridge = setup();
    let fail: (result: AtomCommandResult<void, Error>) => void = () => {};
    mocks.connectSshEnvironment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          fail = resolve;
        }),
    );
    await using _screen = await render(
      <ToastProvider>
        <Owner />
      </ToastProvider>,
    );

    // Notifications are dialogs too, so the form is found by its name.
    const form = page.getByRole("dialog", { name: "Add Environment" });
    await openDialogOnSsh();
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(form.getByRole("button", { name: "Add environment" }));
    await expect.element(page.getByText(/^A slow machine can take/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(form).not.toBeInTheDocument();

    await openDialogOnSsh();
    await expect.element(page.getByPlaceholder("Search hosts or type devbox")).toBeEnabled();
    fail(AsyncResult.fail(new Error("devbox did not answer")));
    await expect.element(page.getByText("Could not add backend").first()).toBeInTheDocument();
    // The error belongs to the closed attempt, not to the form that is open now.
    await expect.element(form).toBeVisible();
    await expect.element(form.getByRole("alert")).not.toBeInTheDocument();
  });
});
