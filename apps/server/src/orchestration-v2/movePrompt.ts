import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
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
 * refused, and the thread would arrive without starting. The limit is on what the agent gets, so
 * quotes count as they expand. `room` is left free for what is added later.
 */
export const movePrompt = (text: string, notes: string, room = 0): string => {
  const limit = PROVIDER_SEND_TURN_MAX_INPUT_CHARS - room;
  const whole = text + notes;
  if (expandAssistantCitationsForProvider(whole).length <= limit) return whole;
  const tail = expandAssistantCitationsForProvider(notes);
  return graphemePrefix(expandAssistantCitationsForProvider(text), limit - tail.length) + tail;
};
