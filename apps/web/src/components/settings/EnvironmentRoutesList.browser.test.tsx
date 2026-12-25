import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionTransientError,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  mergeLearnedRoutes,
  type RouteHealth,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

vi.mock(import("~/state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePreparedConnection: (() => Option.none()) as never,
}));

const NOW = Date.UTC(2030, 0, 1, 12, 0);
vi.mock(import("~/hooks/useNowMinute"), () => ({ useNowMinute: () => "2030-01-01T12:00" }));

const routeHealth = vi.hoisted(() => ({
  current: { failures: new Map(), lastConnected: null } as RouteHealth,
}));

vi.mock(import("~/state/presentation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouteHealth: () => routeHealth.current,
}));

vi.mock(import("~/state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async () => ({ _tag: "Success" })) as never,
}));

import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import type { EnvironmentPresentation } from "~/state/environments";
import { EnvironmentRoutesList } from "./EnvironmentRoutesList";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

function direct(id: string, httpBaseUrl: string): ConnectionRoute {
  return {
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Desk",
      connectionId: id,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId: ENVIRONMENT_ID,
        label: "Desk",
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
      }),
    ),
  };
}

const LAN = direct("lan", "http://192.168.1.10:3773/");

function routesList(
  routes: ReadonlyArray<ConnectionRoute>,
  refusedRouteIds: ReadonlyArray<string> = [],
) {
  const [first, ...rest] = routes;
  const entry: ConnectionCatalogEntry = {
    target: first!.target,
    profile: first!.profile,
    alternateRoutes: rest,
    enabled: true,
  };
  const environment: EnvironmentPresentation = {
    environmentId: ENVIRONMENT_ID,
    label: "Desk",
    displayUrl: null,
    relayManaged: false,
    pinned: false,
    entry,
    connection: { phase: "available", error: null, traceId: null },
    serverConfig: null,
    refusedRouteIds,
  };
  return <EnvironmentRoutesList environment={environment} onAddRoute={() => undefined} />;
}

it("does not offer to remove the only route a found-automatically route depends on", async () => {
  const paired: ConnectionCatalogEntry = {
    target: LAN.target,
    profile: LAN.profile,
    alternateRoutes: [],
    enabled: true,
  };
  const learned = mergeLearnedRoutes({
    entry: paired,
    activeRoute: LAN,
    reported: [{ httpBaseUrl: "https://desk.tail1234.ts.net/", kind: "tailnet" }],
    allowInsecure: true,
  })!;
  await using screen = await render(routesList(learned));
  await expect.element(screen.getByText(/Reported by the machine/)).toBeVisible();

  expect(screen.getByRole("button", { name: "Remove LAN route" }).elements()).toHaveLength(0);
});

it("shows where each route came from, its latest failure and the route that worked last", async () => {
  const tailnet = direct("tailnet", "http://100.101.102.10:3773/");
  routeHealth.current = {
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
  };
  await using screen = await render(routesList([LAN, tailnet]));

  await expect.element(screen.getByText(/Failed .* ago: It timed out\./)).toBeVisible();
  await expect.element(screen.getByText(/Last worked 3h ago/)).toBeVisible();
  expect(screen.getByText(/Source not known/).elements()).toHaveLength(2);
});

it("shows the whole source of a route on a phone-width screen", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const long = direct("long", "http://a-rather-long-machine-name.example-tailnet.ts.net:3773/");
  await using screen = await render(routesList([long]));

  const line = screen.getByText(/Source not known/).element();
  expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
});

it("says once why a route's sign-in was refused, and what to do", async () => {
  routeHealth.current = {
    lastConnected: null,
    failures: new Map([
      [
        "lan",
        {
          error: new ConnectionTransientError({
            reason: "transport",
            detail: "The environment session was revoked.",
          }),
          at: NOW - 5 * 60_000,
          answered: true,
        },
      ],
    ]),
  };
  await using screen = await render(routesList([LAN], ["lan"]));

  await expect.element(screen.getByText("Pair this address again with Add route.")).toBeVisible();
  expect(screen.getByText(/The host refused/).elements()).toHaveLength(0);
});
