const REFUSAL =
  /Invalid parameters for tool '([^']+)': Unknown arguments? (.+?)\. Accepted arguments: /;

/**
 * Whether `message`, from a server of any version, refuses a call of `tool` because it does not
 * know the argument `name`. An MCP server here refuses such a call whole, before it does anything.
 */
export const refusesArgument = (message: string, tool: string, name: string) => {
  const refusal = REFUSAL.exec(message);
  return refusal?.[1] === tool && refusal[2]?.split(", ").includes(`"${name}"`) === true;
};
