import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import {
  collectAssistantCitations,
  expandAssistantCitationsForProvider,
} from "@t3tools/shared/assistantCitations";
import { graphemePrefix } from "@t3tools/shared/graphemes";

// The longest path that Linux takes; macOS takes less.
const MAX_PATH_CHARS = 4096;

/** The history that comes along with a thread names the folders of the machine it was written on. */
export const movedFolderNote = (folder: string) =>
  `\n\nThis thread now works in ${folder}. Paths from before this message are from the other machine: find the same files here.`;

/** What a sender leaves free, so that the receiver's folder note does not push out its own notes. */
export const MOVED_FOLDER_NOTE_ROOM = movedFolderNote("x".repeat(MAX_PATH_CHARS)).length;

/**
 * The first prompt of a moved thread: `text`, cut where needed, and all of `notes`. A longer one is
 * refused, and the thread would arrive without starting. The limit is on what is sent and on what
 * the agent gets, where quotes are expanded. `room` is left free for what is added later.
 */
export const movePrompt = (text: string, notes: string, room = 0): string => {
  const limit = PROVIDER_SEND_TURN_MAX_INPUT_CHARS - room;
  const citations = collectAssistantCitations(text);
  // Cut before expanding, as the quotes come last and would go first. Half a link quotes nothing.
  const cutAt = (length: number) => {
    const cut = graphemePrefix(text, length);
    const split = citations.find(({ start, end }) => start < cut.length && cut.length < end);
    return (split === undefined ? cut : text.slice(0, split.start)) + notes;
  };
  let fits = 0;
  let tooLong = text.length + 1;
  while (tooLong - fits > 1) {
    const middle = Math.floor((fits + tooLong) / 2);
    if (expandAssistantCitationsForProvider(cutAt(middle)).length <= limit) fits = middle;
    else tooLong = middle;
  }
  const prompt = cutAt(fits);
  return prompt.length <= limit ? prompt : expandAssistantCitationsForProvider(prompt);
};
