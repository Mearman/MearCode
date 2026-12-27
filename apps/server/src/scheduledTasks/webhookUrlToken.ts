export const WITHHELD = "[withheld]";

// An id is read up to the next slash encoded as often as the one before it, so without a limit a
// text with ever deeper addresses would be read to its end for each of them.
const MAX_ENCODINGS = 4;

interface Separator {
  readonly start: number;
  readonly end: number;
  /** "/" for a slash, escaped or not, or the number of times that it is percent-encoded. */
  readonly level: "/" | number;
}

const isEncodedSlash = (text: string, at: number) =>
  text[at] === "2" && (text[at + 1] === "f" || text[at + 1] === "F");

const separatorAt = (text: string, start: number): Separator | undefined => {
  if (text[start] === "%") {
    let end = start + 1;
    while (text.startsWith("25", end)) end += 2;
    const level = (end - start + 1) / 2;
    return isEncodedSlash(text, end) && level <= MAX_ENCODINGS
      ? { start, end: end + 2, level }
      : undefined;
  }
  let end = start;
  while (text[end] === "\\") end += 1;
  if (text[end] === "/") return { start, end: end + 1, level: "/" };
  return end > start && /^u002f$/i.test(text.slice(end, end + 5))
    ? { start, end: end + 5, level: "/" }
    : undefined;
};

/** Where the separator that ends at `end` starts, or undefined when none does. */
const separatorBefore = (text: string, end: number): number | undefined => {
  let start = end;
  if (text[end - 1] === "/") start = end - 1;
  else if (/^u002f$/i.test(text.slice(Math.max(0, end - 5), end)) && text[end - 6] === "\\") {
    start = end - 5;
  } else if (isEncodedSlash(text, end - 2)) {
    start = end - 2;
    while (text.startsWith("25", start - 2)) start -= 2;
    return text[start - 1] === "%" ? start - 1 : undefined;
  } else return undefined;
  while (text[start - 1] === "\\") start -= 1;
  return start;
};

const ENDS_ID = /[\s"'/\\]/;

/** The separator after the id that starts at `start`, written as the one before the id. */
const idEnd = (text: string, start: number, level: Separator["level"]): Separator | undefined => {
  for (let at = start; at < text.length; at += 1) {
    const character = text[at]!;
    const separator =
      character === "%" || character === "/" || character === "\\"
        ? separatorAt(text, at)
        : undefined;
    if (separator?.level === level) return at === start ? undefined : separator;
    if (ENDS_ID.test(character)) return undefined;
  }
  return undefined;
};

/** The start of the token of the address whose `hooks` starts at `hooks`. */
const tokenStart = (text: string, hooks: number): number | undefined => {
  const wordEnd = separatorBefore(text, hooks);
  if (wordEnd === undefined) return undefined;
  const word = ["api", "v1"].find((name) => text.endsWith(name, wordEnd));
  if (word === undefined || separatorBefore(text, wordEnd - word.length) === undefined) {
    return undefined;
  }
  let before = separatorAt(text, hooks + "hooks".length);
  if (word === "v1" && before !== undefined) {
    const keyEnd = before.end + 16;
    before = /^[0-9a-f]{16}$/.test(text.slice(before.end, keyEnd))
      ? separatorAt(text, keyEnd)
      : undefined;
  }
  return before === undefined ? undefined : idEnd(text, before.end, before.level)?.end;
};

const isTokenCharacter = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 45 ||
  code === 95;

const tokenEnd = (text: string, start: number) => {
  let end = start;
  for (;;) {
    if (isTokenCharacter(text.charCodeAt(end))) end += 1;
    else if (text[end] === "%" && /^[\da-f]{2}$/i.test(text.slice(end + 1, end + 3))) end += 3;
    else return end;
  }
};

/**
 * Shows a webhook URL with its last segment withheld, as Settings is where the full URL lives.
 * Tool output can contain JSON-escaped slashes, percent-encoded token bytes and whole encoded URLs.
 * It scans by hand because a pattern for this runs out of stack on a segment of a few megabytes.
 */
export const withoutWebhookUrlToken = (text: string) => {
  let shown = "";
  let copied = 0;
  for (let hooks = text.indexOf("hooks"); hooks >= 0;) {
    const start = tokenStart(text, hooks);
    const end = start === undefined ? undefined : tokenEnd(text, start);
    if (start !== undefined && end !== undefined && end > start) {
      shown += text.slice(copied, start) + WITHHELD;
      copied = end;
      hooks = text.indexOf("hooks", end);
    } else hooks = text.indexOf("hooks", hooks + "hooks".length);
  }
  return copied === 0 ? text : shown + text.slice(copied);
};
