import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";

import { writeFileAtomically } from "../lib/atomic-file";
import { documentOutboxFiles } from "./command-outbox-files";

async function documentFile(name: string) {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, name);
}

/** A file outside the client cache, so clearing cached data keeps what was not sent. */
export const mobileCommandOutboxStore = makeCommandOutboxStore(
  fileCommandOutboxStorage(documentOutboxFiles(documentFile, writeFileAtomically), "kept"),
);
