import { expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import { requestBlockFromError } from "./requestBlock.ts";

it("tells a refused certificate and a likely local network refusal from other failures", () => {
  const read = (error: string, input: { elapsedMs?: number; platform?: string } = {}) =>
    requestBlockFromError({
      error: `Error: net::${error}`,
      elapsedMs: 5,
      localNetwork: true,
      platform: "darwin",
      ...input,
    });
  expect(read("ERR_CERT_AUTHORITY_INVALID", { platform: "win32" })).toBe("certificate");
  expect(read("ERR_ADDRESS_UNREACHABLE")).toBe("local-network");
  expect(read("ERR_ADDRESS_UNREACHABLE", { platform: "linux" })).toBeNull();
  // The system looked for the machine first, so nothing refused the connection.
  expect(read("ERR_ADDRESS_UNREACHABLE", { elapsedMs: 900 })).toBeNull();
  expect(read("ERR_CONNECTION_REFUSED")).toBeNull();
});
