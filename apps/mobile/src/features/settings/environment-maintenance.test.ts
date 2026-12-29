import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { canMaintainEnvironment, findEnvironmentUpdate } from "./environment-maintenance";

afterEach(() => vi.unstubAllGlobals());

describe("environment maintenance access", () => {
  it("requires a connected authenticated session with operate permission", () => {
    const session = {
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: [AuthOrchestrationOperateScope],
    };
    expect(canMaintainEnvironment(session, true)).toBe(true);
    expect(canMaintainEnvironment(session, false)).toBe(false);
    expect(canMaintainEnvironment({ ...session, authenticated: false }, true)).toBe(false);
    expect(canMaintainEnvironment({ ...session, scopes: [] }, true)).toBe(false);
    const { scopes: _, ...legacy } = session;
    expect(canMaintainEnvironment(legacy, true)).toBe(false);
    expect(canMaintainEnvironment(null, true)).toBe(false);
  });

  it.each([
    { permissions: ["environment:maintain"], expected: true },
    { permissions: ["providers:manage"], expected: false },
  ] as const)(
    "honors exact permissions over legacy scopes: $permissions",
    ({ permissions, expected }) => {
      expect(
        canMaintainEnvironment(
          {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "session",
              serverUpdateScope: "environment:maintain",
            },
            scopes: ["orchestration:operate"],
            permissions,
          },
          true,
        ),
      ).toBe(expected);
    },
  );
});

describe("environment release checks", () => {
  const UPSTREAM = "pingdotgg/t3code";
  const signal = new AbortController().signal;
  const feed = (...tags: ReadonlyArray<string>) =>
    new Response(
      `<feed><id>tag:github.com,2008:https://github.com/pingdotgg/t3code/releases</id>${tags
        .map((tag) => `<entry><id>tag:github.com,2008:Repository/1/${tag}</id></entry>`)
        .join("")}</feed>`,
    );

  it("keeps nightly and preview hosts on their channel without using the anonymous API quota", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "https://github.com/pingdotgg/t3code/releases.atom"
          ? feed(
              "desktop-preview",
              "v1.0.0-preview.20260924.3",
              "v1.0.0-nightly.20260924.2",
              "v1.0.0",
              "v1.0.0-nightly.20260923.1",
            )
          : new Response(null, { status: 403 }),
      ),
    );
    expect(
      await findEnvironmentUpdate("1.0.0-nightly.20260923.1", UPSTREAM, undefined, signal),
    ).toBe("1.0.0-nightly.20260924.2");
    expect(
      await findEnvironmentUpdate("1.0.0-nightly.20260924.2", UPSTREAM, undefined, signal),
    ).toBeNull();
    expect(
      await findEnvironmentUpdate("1.0.0-preview.20260923.1", UPSTREAM, undefined, signal),
    ).toBe("1.0.0-preview.20260924.3");
    expect(
      await findEnvironmentUpdate("1.0.0-preview.20260925.1", UPSTREAM, undefined, signal),
    ).toBeNull();
  });

  it("reads another repository's nightlies from its pointer, never its tag feed", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requests.push(url);
        if (url === "https://github.com/owner/fork/releases/download/update-feed/nightly.json") {
          return Response.json({ tag_name: "v1.0.1-nightly.20260924.40" });
        }
        throw new Error(`Unexpected release request: ${url}`);
      }),
    );
    expect(
      await findEnvironmentUpdate("1.0.1-nightly.20260923.31", "owner/fork", undefined, signal),
    ).toBe("1.0.1-nightly.20260924.40");
    expect(requests).toEqual([
      "https://github.com/owner/fork/releases/download/update-feed/nightly.json",
    ]);
  });

  it("lists another repository's releases when its pointer offers nothing newer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "https://github.com/owner/fork/releases/download/update-feed/nightly.json") {
          return Response.json({ tag_name: "v1.0.1-nightly.20260923.31" });
        }
        if (url === "https://api.github.com/repos/owner/fork/releases?per_page=100&page=1") {
          return Response.json([{ tag_name: "v1.0.1-nightly.20260924.40" }]);
        }
        throw new Error(`Unexpected release request: ${url}`);
      }),
    );
    expect(
      await findEnvironmentUpdate("1.0.1-nightly.20260923.31", "owner/fork", undefined, signal),
    ).toBe("1.0.1-nightly.20260924.40");
  });

  it("lists another repository's releases when it has no pointer yet", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "https://github.com/owner/fork/releases/download/update-feed/nightly.json") {
          return new Response(null, { status: 404 });
        }
        if (url === "https://api.github.com/repos/owner/fork/releases?per_page=100&page=1") {
          return Response.json([{ tag_name: "v1.0.1-nightly.20260924.40" }]);
        }
        throw new Error(`Unexpected release request: ${url}`);
      }),
    );
    expect(
      await findEnvironmentUpdate("1.0.1-nightly.20260923.31", "owner/fork", undefined, signal),
    ).toBe("1.0.1-nightly.20260924.40");
  });

  it("reads another repository's stable release from that repository", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "https://github.com/owner/fork/releases/latest"
          ? Response.json({ tag_name: "v1.0.2" })
          : new Response(null, { status: 404 }),
      ),
    );
    expect(await findEnvironmentUpdate("1.0.1", "owner/fork", undefined, signal)).toBe("1.0.2");
  });

  it("offers a Mac server the newest release that has its archive", async () => {
    const files = "https://github.com/owner/fork/releases/download";
    let macArchive = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "https://github.com/owner/fork/releases/latest") {
          return Response.json({ tag_name: "v1.0.3" });
        }
        if (url === `${files}/v1.0.3/SHA256SUMS`) {
          const target = macArchive ? "darwin-arm64" : "linux-x64";
          return new Response(`${"a".repeat(64)}  t3-1.0.3-${target}.tar.gz\n`);
        }
        if (url === "https://api.github.com/repos/owner/fork/releases?per_page=100&page=1") {
          return Response.json([
            { tag_name: "v1.0.3", assets: [{ name: "t3-1.0.3-linux-x64.tar.gz" }] },
            { tag_name: "v1.0.2", assets: [{ name: "t3-1.0.2-darwin-arm64.tar.gz" }] },
          ]);
        }
        throw new Error(`Unexpected release request: ${url}`);
      }),
    );
    const find = (version: string) =>
      findEnvironmentUpdate(version, "owner/fork", "darwin-arm64", signal);
    expect(await find("1.0.1")).toBe("1.0.2");
    expect(await find("1.0.2")).toBeNull();
    macArchive = true;
    expect(await find("1.0.2")).toBe("1.0.3");
  });
});
