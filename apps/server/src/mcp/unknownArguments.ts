const REFUSAL =
  /Invalid parameters for tool '([^']+)': Unknown arguments? (.+?)\. Accepted arguments: /;

// Some older servers word an unknown argument as a schema failure instead.
const EXCESS =
  /Invalid parameters for tool '([^']+)': Expected no excess property\s+at \["([^"]+)"\]/;

/**
 * Whether `message`, from a server of any version, refuses a call of `tool` because it does not
 * know the argument `name`. An MCP server here refuses such a call whole, before it does anything.
 */
export const refusesArgument = (message: string, tool: string, name: string) => {
  const refusal = REFUSAL.exec(message);
  if (refusal !== null) {
    return refusal[1] === tool && refusal[2]?.split(", ").includes(`"${name}"`) === true;
  }
  const excess = EXCESS.exec(message);
  return excess?.[1] === tool && excess[2] === name;
};
