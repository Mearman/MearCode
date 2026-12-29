import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceConfigMap,
  ProviderInstanceConfig,
  WorkloadHeaders,
} from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import { workloadHeaders } from "./workload.ts";

const isWorkloadHeaders = Schema.is(WorkloadHeaders);
const isProviderInstanceConfig = Schema.is(ProviderInstanceConfig);
const isProviderInstanceConfigMap = Schema.is(ProviderInstanceConfigMap);

const endpoint = "https://gateway.example.org/api";
const target = WorkloadHeaders.make({
  endpoint,
  project: "X-Workload-Project",
  repo: "X-Workload-Repo",
});
const input = { target, projectId: "project" };
const cwd = "/Users/dev/Developer/org/repo-worktrees/topic";

it("attaches only explicitly selected neutral labels to exactly the configured endpoint", () => {
  expect(workloadHeaders(input, endpoint, cwd)).toEqual({
    "X-Workload-Project": "project",
    "X-Workload-Repo": "org/repo",
  });
  expect(workloadHeaders(undefined, endpoint, cwd)).toEqual({});
  expect(workloadHeaders(input, endpoint + "/other", cwd)).toEqual({});
  expect(workloadHeaders({ ...input, projectId: "x\r\nY: z" }, endpoint, null)).toEqual({});
});

it.each(["api.openai.com", "api.anthropic.com", "chatgpt.com", "api.anthropic.com."])(
  "refuses %s",
  (host) => {
    const url = "https://" + host;
    expect(isWorkloadHeaders({ ...target, endpoint: url })).toBe(false);
    expect(workloadHeaders({ ...input, target: { ...target, endpoint: url } }, url, cwd)).toEqual(
      {},
    );
  },
);

it.each(["X-Claude-Project", "Anthropic-Repo", "X-Stainless-Repo", "X-Codex-Project"])(
  "refuses %s",
  (project) => {
    expect(isWorkloadHeaders({ ...target, project })).toBe(false);
  },
);

it("refuses a second owner and empty or wildcard borrower lists", () => {
  const instance = (reserveOwner: string, projects: string[]) => ({
    driver: "codex",
    quota: {
      group: "a",
      dedicated_for: "client",
      reserveOwner,
      borrow_policy: { enabled: true, projects, reserve_7d_percent: 20, ceiling_5h_percent: 45 },
    },
  });
  expect(isProviderInstanceConfig(instance("instance", ["approved"]))).toBe(true);
  expect(isProviderInstanceConfig(instance("proxy", ["approved"]))).toBe(false);
  expect(isProviderInstanceConfig(instance("instance", []))).toBe(false);
  expect(isProviderInstanceConfig(instance("instance", ["*"]))).toBe(false);
});

it("refuses a second allocator configured through an alias of the same source account", () => {
  const quota = {
    group: "a",
    source: { id: "gateway", account: "shared" },
    dedicated_for: "client",
  };
  const instance = (reserveOwner: string) => ({
    driver: "codex",
    quota: { ...quota, reserveOwner },
  });
  expect(
    isProviderInstanceConfigMap({ first: instance("proxy"), alias: instance("instance") }),
  ).toBe(false);
  expect(
    isProviderInstanceConfigMap({
      first: instance("instance"),
      alias: instance("instance"),
    }),
  ).toBe(false);
  expect(isProviderInstanceConfigMap({ first: instance("proxy"), alias: instance("proxy") })).toBe(
    true,
  );
});
