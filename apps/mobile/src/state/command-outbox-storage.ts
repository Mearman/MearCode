import {
  fileCommandOutboxStorage,
  makeCommandOutboxStore,
} from "@t3tools/client-runtime/platform";

import { writeFileAtomically } from "../lib/atomic-file";

async function documentFile(name: string) {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, name);
}

/** A file outside the client cache, so clearing cached data keeps what was not sent. */
export const mobileCommandOutboxStore = makeCommandOutboxStore(
  fileCommandOutboxStorage(
    {
      read: async (name) => {
        const file = await documentFile(name);
        return file.exists ? await file.text() : null;
      },
      write: async (name, text) => writeFileAtomically(await documentFile(name), text),
      remove: async (name) => {
        const file = await documentFile(name);
        if (file.exists) file.delete();
      },
    },
    "kept",
  ),
);
