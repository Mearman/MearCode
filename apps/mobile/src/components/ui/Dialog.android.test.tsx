import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

// Every click handler a button was rendered with, so a test can deliver a
// native event that was dispatched against an older render.
const renderedClicks = vi.hoisted(() => [] as Array<() => void>);
const native = vi.hoisted(() => ({ back: () => {} }));

vi.mock("@expo/ui/jetpack-compose", () => {
  const Slot = (props: { readonly children?: ReactNode }) => <div>{props.children}</div>;
  const Button = (props: { readonly children?: ReactNode; readonly onClick?: () => void }) => {
    if (props.onClick) renderedClicks.push(props.onClick);
    return <button onClick={props.onClick}>{props.children}</button>;
  };
  return {
    AlertDialog: Object.assign(
      (props: {
        readonly children?: ReactNode;
        readonly onDismissRequest: () => void;
        readonly properties: { readonly dismissOnBackPress: boolean };
      }) => {
        native.back = () => props.properties.dismissOnBackPress && props.onDismissRequest();
        return <Slot>{props.children}</Slot>;
      },
      { Title: Slot, Text: Slot, DismissButton: Slot, ConfirmButton: Slot },
    ),
    Button,
    OutlinedButton: Button,
    Column: Slot,
    FlowRow: Slot,
    Icon: () => null,
    OutlinedTextField: Object.assign(Slot, { Label: Slot, Placeholder: Slot }),
    Text: Slot,
    useNativeState: (value: unknown) => ({ get: () => value }),
  };
});
vi.mock("./NativeThemeHost.android", () => ({
  NativeThemeHost: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("../../features/settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({}),
}));
vi.mock("../../lib/mobileTheme", () => ({ themeColorWithContrast: () => "#ffffff" }));

import type { OutboxNotice } from "@t3tools/client-runtime/state/outbox-notices";
import { presentOutboxNotices } from "@t3tools/client-runtime/state/outbox-notices";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react-native";

import { showOutboxNoticeAlert } from "../../features/threads/outboxNoticeAlert";
import * as Dialog from "./Dialog.android";

const roots: Root[] = [];

function mountHost() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<Dialog.Host />));
  return { root, container };
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  renderedClicks.length = 0;
  document.body.innerHTML = "";
});

it("keeps presenting dialogs after an older root's Host unmounts", () => {
  // Android activity replacement mounts the new root before the old one stops.
  const previous = mountHost();
  const current = mountHost();
  roots.splice(roots.indexOf(previous.root), 1);
  act(() => previous.root.unmount());

  act(() => Dialog.alert("Saved", undefined, [{ text: "OK" }]));

  expect(current.container.textContent).toContain("Saved");
});

// regression: one replaced dialog kept every later notice off the screen until the next start
it("shows an outbox notice again after the dialog that replaced it, and never replaces one", async () => {
  const { container } = mountHost();
  const notice = (id: string): OutboxNotice => ({
    id,
    title: `Notice ${id}`,
    description: "It was not applied.",
    about: { type: "failed", commandId: CommandId.make(id) },
  });
  const closed: Array<string> = [];
  const registry = AtomRegistry.make();
  const noticesAtom = Atom.make([notice("one"), notice("two")]).pipe(Atom.keepAlive);
  const press = (label: string) =>
    act(async () => {
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click();
    });

  // At launch another service has a dialog up.
  act(() => Dialog.alert("Permissions have changed", undefined, [{ text: "Later" }]));
  let stop = () => {};
  await act(async () => {
    stop = presentOutboxNotices({
      registry,
      noticesAtom,
      close: {
        label: "close",
        run: (_registry, { about }) =>
          Effect.sync(() => {
            if (about.type === "failed") closed.push(about.commandId);
          }),
      },
      show: (shown) => showOutboxNoticeAlert(shown, mSource, Dialog.alertWhenFree),
    });
  });
  expect(container.textContent).toContain("Permissions have changed");
  await press("Later");
  expect(container.textContent).toContain("Notice one");

  await act(async () => Dialog.alert("Something else", undefined, [{ text: "Close" }]));
  expect(container.textContent).toContain("Something else");
  await press("Close");
  expect(container.textContent).toContain("Notice one");
  expect(closed).toEqual([]);

  await press("Got it");
  await vi.waitFor(() => expect(container.textContent).toContain("Notice two"));
  await press("Got it");
  await vi.waitFor(() => expect(closed).toEqual(["one", "two"]));
  stop();
});

it("answers Back like the Cancel button, unless the dialog must stay", () => {
  const { container } = mountHost();
  const cancel = vi.fn();
  const buttons = [{ text: "Cancel", style: "cancel" as const, onPress: cancel }, { text: "Go" }];

  act(() => Dialog.alert("Merge?", undefined, buttons));
  act(() => native.back());
  expect(container.textContent).toBe("");
  expect(cancel).toHaveBeenCalledTimes(1);

  act(() => Dialog.alert("Enter this code", undefined, buttons, { cancelable: false }));
  act(() => native.back());
  expect(container.textContent).toContain("Enter this code");
  expect(cancel).toHaveBeenCalledTimes(1);
});
