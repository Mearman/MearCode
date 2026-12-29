import { isObject, type Json } from "@t3tools/provider-core/server/sessionTranscript";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { parse as parseToml } from "smol-toml";

const readToml = (text: string): Json => {
  try {
    const value: unknown = parseToml(text);
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};

/** The values that `flags` have in these arguments, as `-c value`, `-c=value` or `-cvalue`. */
const flagValues = (args: ReadonlyArray<string>, [short, long]: readonly [string, string]) =>
  args.flatMap((arg, index) => {
    if (arg === short || arg === long) return args[index + 1] ?? [];
    if (arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
    return arg.startsWith(short) && !arg.startsWith("--")
      ? arg.slice(short.length).replace(/^=/, "")
      : [];
  });

/** The model provider that Codex uses with this `config.toml` and these launch arguments. */
export const codexModelProvider = (configToml: string, launchArgs: string): string => {
  const args = tokenizeCliArgs(launchArgs);
  const config = readToml(configToml);
  const settings = flagValues(args, ["-c", "--config"]);
  /** What `-c key=value` sets, the last one winning. */
  const override = (key: string) => {
    const value = settings
      .flatMap((setting) => new RegExp(`^\\s*${key}\\s*=(.*)$`, "s").exec(setting)?.[1] ?? [])
      .at(-1);
    // Codex takes a value that is no TOML as it is.
    return value === undefined ? undefined : (readToml(`value=${value}`).value ?? value.trim());
  };
  const profile =
    flagValues(args, ["-p", "--profile"]).at(-1) ?? override("profile") ?? config.profile;
  const profiles = isObject(config.profiles) ? config.profiles : {};
  const chosen = typeof profile === "string" ? profiles[profile] : undefined;
  const candidates = [
    override("model_provider"),
    isObject(chosen) ? chosen.model_provider : undefined,
    config.model_provider,
  ];
  return candidates.find((value) => typeof value === "string") ?? "openai";
};
