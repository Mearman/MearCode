import type {
  OrchestrationV2ThreadReference,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { UserInputAttachmentAnswerPayload } from "@t3tools/contracts/providerPolicy";
import { questionAnswerEntries } from "@t3tools/shared/questionAnswers";
import { mSource, msg, type M } from "gt-i18n";

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

/** Who answered a question, where that was not the person: an answer without an author is unknown. */
export type QuestionAnswerer =
  | { readonly kind: "thread"; readonly reference: OrchestrationV2ThreadReference }
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "agent" | "app" | "unknown" };

export function questionAnswerer(
  item: OrchestrationV2TurnItem | undefined,
): QuestionAnswerer | null {
  if (item?.type !== "user_input_request") return null;
  // Servers before `answerAuthor` named only an agent that answered from a thread.
  if (item.answeredBy !== undefined) return { kind: "thread", reference: item.answeredBy };
  const author = item.answerAuthor;
  if (author === undefined) return item.questionAnswer === undefined ? null : { kind: "unknown" };
  switch (author.type) {
    case "user":
      return null;
    case "guest":
      return { kind: "named", name: author.name };
    case "agent":
      return author.client === undefined
        ? { kind: "agent" }
        : { kind: "named", name: author.client };
    case "automation":
    case "app":
      return { kind: "app" };
  }
}

/** The line under an answered question, or null when the person answered. `title` names a thread. */
export function questionAnswererLabel(
  answerer: QuestionAnswerer | null,
  title: string | null | undefined,
  resolve: M = mSource,
): string | null {
  switch (answerer?.kind) {
    case undefined:
      return null;
    case "thread": {
      const name = title?.trim() || answerer.reference.title?.trim();
      return name ? resolve(msg`Answered by ${{ name }}`) : resolve(msg("Answered by an agent"));
    }
    case "named":
      return resolve(msg`Answered by ${{ name: answerer.name }}`);
    case "agent":
      return resolve(msg("Answered by an agent"));
    case "app":
      return resolve(msg("Answered automatically"));
    case "unknown":
      return resolve(msg("It is not known who answered"));
  }
}

export function noneSelectedLabel(resolve: M = mSource) {
  return resolve(msg("None selected"));
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  const entries = questionAnswerEntries(answer, questions).map(({ noneSelected, ...entry }) => ({
    ...entry,
    text: noneSelected ? noneSelectedLabel(resolve) : entry.text,
  }));
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}
