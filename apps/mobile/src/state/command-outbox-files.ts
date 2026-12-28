import type { CommandOutboxFiles } from "@t3tools/client-runtime/platform";

interface DocumentFile {
  readonly exists: boolean;
  readonly text: () => Promise<string>;
  readonly delete: () => void;
}

/** The outbox's files, each opened by its name with `open`. */
export const documentOutboxFiles = <File extends DocumentFile>(
  open: (name: string) => Promise<File>,
  write: (file: File, text: string) => Promise<void>,
): CommandOutboxFiles => ({
  read: async (name) => {
    const file = await open(name);
    return file.exists ? await file.text() : null;
  },
  write: async (name, text) => write(await open(name), text),
  remove: async (name) => {
    const file = await open(name);
    if (file.exists) file.delete();
  },
});
