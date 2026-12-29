import {
  isCustomWorkloadEndpoint,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";

/** Keep the repository label without persisting a transcript's absolute working directory. */
export function usageRepo(cwd: unknown): string | undefined {
  if (typeof cwd !== "string") return undefined;
  const parts = cwd.split(/[\\/]/u).filter(Boolean);
  const root = parts.lastIndexOf("Developer");
  const owner = parts[root + 1];
  const name = parts[root + 2];
  return root >= 0 && owner && name ? `${owner}/${name.replace(/-worktrees$/u, "")}` : parts.at(-1);
}

/** Resolve the exact opt-in route again after applying the provider's workspace settings. */
export function workloadHeaders(
  input:
    | {
        readonly target: NonNullable<ProviderInstanceConfig["workloadHeaders"]>;
        readonly projectId: string;
      }
    | undefined,
  endpoint: string | undefined,
  cwd: string | null | undefined,
): Record<string, string> {
  if (!input || !endpoint || !isCustomWorkloadEndpoint(endpoint)) return {};
  const normalise = (url: string) => new URL(url).href.replace(/\/$/u, "");
  if (normalise(input.target.endpoint) !== normalise(endpoint)) return {};
  const labels: Record<string, string> = {};
  const repo = usageRepo(cwd);
  const valid = (value: string) =>
    value.length <= 128 && /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)?$/u.test(value);
  if (input.target.project && valid(input.projectId))
    labels["X-Workload-Project"] = input.projectId;
  if (input.target.repo && repo && valid(repo)) labels["X-Workload-Repo"] = repo;
  return labels;
}
