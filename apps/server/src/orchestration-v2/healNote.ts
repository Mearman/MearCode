import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

export const HEAL_NOTE_PREFIX = "turn-item:healed:";

/** The item that tells a person what a heal did, always news and never part of a run. */
export const isHealNoteId = (id: string): boolean => id.startsWith(HEAL_NOTE_PREFIX);

/** Whether an event tells of a heal, which also changed rows that no event describes. */
export const isHealNote = (event: OrchestrationV2DomainEvent): boolean =>
  event.type === "turn-item.updated" && isHealNoteId(event.payload.id);
