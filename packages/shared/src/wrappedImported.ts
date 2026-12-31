/** An import repeats a prompt T3 Code stored itself, or one the same session brought in twice. */
const SAME_PROMPT_WITHIN_MS = 60_000;

/**
 * How much of a prompt tells it from another. It is longer than the 255 bytes a file name can have,
 * so a path at the start always shows its second slash and is not taken for a slash command.
 */
export const WRAPPED_OPENING_LENGTH = 300;

export interface WrappedImportable {
  readonly at: number;
  /** The start of the text, without leading space. */
  readonly opening: string;
  /** Read from an agent's own session files rather than sent through T3 Code. */
  readonly imported: boolean;
}

/**
 * Drops the imported prompts that are not the person's own, or that are already counted. An agent's
 * files also hold blocks it put there itself, which open with a tag. Prompts sent through T3 Code
 * are always kept. The result is in no particular order.
 */
export function countedPrompts<T extends WrappedImportable>(prompts: ReadonlyArray<T>): T[] {
  const kept: T[] = [];
  const seen = new Map<string, number[]>();
  const keep = (prompt: T) => {
    kept.push(prompt);
    const times = seen.get(prompt.opening);
    if (times) times.push(prompt.at);
    else seen.set(prompt.opening, [prompt.at]);
  };
  for (const prompt of prompts) if (!prompt.imported) keep(prompt);
  for (const prompt of prompts) {
    if (!prompt.imported || prompt.opening.startsWith("<")) continue;
    const times = seen.get(prompt.opening);
    if (times?.some((at) => Math.abs(at - prompt.at) < SAME_PROMPT_WITHIN_MS)) continue;
    keep(prompt);
  }
  return kept;
}
