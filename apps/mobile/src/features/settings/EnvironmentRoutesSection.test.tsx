import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  ConnectionTransientError,
  type RouteHealth,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const NOW = Date.UTC(2030, 0, 1, 12, 0);

const { Children, state } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  state: {
    entries: new Map<unknown, unknown>(),
    health: { failures: new Map(), lastConnected: null } as unknown,
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: Children,
  View: Children,
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: Children },
  ReduceMotion: { System: "system" },
  useAnimatedStyle: () => ({}),
  withTiming: (value: number) => value,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    atom === "catalog" ? { entries: state.entries } : atom === "health" ? state.health : null,
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: { catalogValueAtom: "catalog", reorderRoutes: {}, removeRoute: {} },
}));
vi.mock("../../connection/onboarding", () => ({ pairRouteDirectly: {} }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: () => "presentation",
    routeHealthAtom: () => "health",
  },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => "prepared" },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => NOW }));
vi.mock("../../lib/cn", () => ({ cn: () => "" }));
vi.mock("../connection/connectionTone", () => ({ connectionTone: () => ({}) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: () => null }));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("./access/SessionPermissions", () => ({ SessionPermissions: () => null }));
vi.mock("./components/SettingsDragHandle", () => ({ SettingsDragHandle: () => null }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));

import { EnvironmentRoutesSection } from "./EnvironmentRoutesSection";

const environmentId = EnvironmentId.make("environment-1");

function direct(id: string, httpBaseUrl: string, source?: "typed"): ConnectionRoute {
  return {
    target: new BearerConnectionTarget({ environmentId, label: "Desk", connectionId: id }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId,
        label: "Desk",
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
        ...(source === undefined ? {} : { source }),
      }),
    ),
  };
}

it("shows where each route came from, its latest failure and the route that worked last", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const lan = direct("lan", "http://192.168.1.10:3773/", "typed");
  const tailnet = direct("tailnet", "http://100.101.102.10:3773/");
  const entry: ConnectionCatalogEntry = {
    target: lan.target,
    profile: lan.profile,
    alternateRoutes: [tailnet],
    enabled: true,
  };
  state.entries = new Map([[environmentId, entry]]);
  state.health = {
    lastConnected: { routeId: "tailnet", at: NOW - 3 * 3_600_000 },
    failures: new Map([
      [
        "lan",
        {
          error: new ConnectionTransientError({ reason: "timeout", detail: "It timed out." }),
          at: NOW - 5 * 60_000,
          answered: false,
        },
      ],
    ]),
  } satisfies RouteHealth;
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() =>
      root.render(
        <EnvironmentRoutesSection
          environmentId={environmentId}
          connected={false}
          onAddRoute={() => undefined}
        />,
      ),
    );
    const lines = [...container.querySelectorAll("p")].map((line) => line.textContent);
    expect(lines).toContain("http://192.168.1.10:3773/ · Typed in");
    expect(lines).toContain("http://100.101.102.10:3773/ · Source not known");
    expect(lines).toContain("Failed 5m ago: It timed out.");
    expect(lines).toContain("Last worked 3h ago");
  } finally {
    act(() => root.unmount());
  }
});
