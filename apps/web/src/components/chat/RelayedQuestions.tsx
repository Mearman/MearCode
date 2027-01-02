import { isCommentSubmitShortcut } from "../diffs/commentSubmitShortcut";
import { useAtomValue } from "@effect/atom-react";
import {
  type RelayedQuestion,
  relayedQuestionKey,
} from "@t3tools/client-runtime/state/relayed-questions";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  appendUnsentAnswers,
  displacedCustomAnswer,
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
  type ThreadUserInputQuestion,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { T, useGT, useMessages, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { relayedQuestionsAtom } from "../../state/relayedQuestions";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { PendingLoadFailedNotice } from "./WaitingRequestCards";

const NO_DRAFTS: Record<string, PendingUserInputDraftAnswer> = {};

// The asking thread prunes its drafts only while it is loaded.
function clearDraft(draftKey: string) {
  usePendingUserInputAnswers.setState(({ [draftKey]: _answered, ...others }) => others, true);
}

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

function QuestionOptions({
  question,
  draft,
  disabled,
  labelledBy,
  onToggle,
}: {
  question: ThreadUserInputQuestion;
  draft: PendingUserInputDraftAnswer | undefined;
  disabled: boolean;
  labelledBy: string;
  onToggle: (value: string) => void;
}) {
  const options = question.options.map((option) => {
    const value = option.value ?? option.label;
    return { option, value, selected: isPendingUserInputOptionSelected(question, draft, value) };
  });
  const row = ({ option, value, selected }: (typeof options)[number]) => (
    <div key={value}>
      <label className="flex items-start gap-2">
        <span className="flex h-5 shrink-0 items-center">
          {question.multiSelect ? (
            <Checkbox
              checked={selected}
              disabled={disabled}
              onCheckedChange={() => onToggle(value)}
            />
          ) : (
            <Radio value={value} />
          )}
        </span>
        <span className="min-w-0 wrap-anywhere">
          <span className="block text-sm" dir="auto">
            {option.label}
          </span>
          {option.description && option.description !== option.label ? (
            <span className="block text-muted-foreground" dir="auto">
              {option.description}
            </span>
          ) : null}
        </span>
      </label>
      {option.preview ? (
        <ChatMarkdown text={option.preview} cwd={undefined} lineBreaks className="ps-6 text-xs" />
      ) : null}
    </div>
  );
  return question.multiSelect ? (
    <div role="group" aria-labelledby={labelledBy} className="flex flex-col gap-2">
      {options.map(row)}
    </div>
  ) : (
    <RadioGroup
      aria-labelledby={labelledBy}
      disabled={disabled}
      value={options.find(({ selected }) => selected)?.value ?? null}
      onValueChange={(value) => {
        if (typeof value === "string") onToggle(value);
      }}
    >
      {options.map(row)}
    </RadioGroup>
  );
}

function RelayedQuestionForm({
  thread,
  request,
}: {
  thread: ScopedThreadRef;
  request: ThreadPendingUserInput;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shared with the asking thread, so an answer begun in either place is in both.
  const draftKey = userInputDraftKey(thread.environmentId, thread.threadId, request.requestId);
  const stored = usePendingUserInputAnswers((state) => state[draftKey] ?? NO_DRAFTS);
  const drafts = seedUserInputDraftAnswers(request.questions, stored);
  const answers = buildPendingUserInputAnswers(request.questions, drafts);
  const live = request.responseCapability !== "not_resumable";
  const disabled = !canOperate || !live || responding || request.cut === true;

  const change = (
    question: ThreadUserInputQuestion,
    update: (draft: PendingUserInputDraftAnswer | undefined) => PendingUserInputDraftAnswer,
  ) => {
    const all = usePendingUserInputAnswers.getState();
    const before = seedUserInputDraftAnswers([question], all[draftKey] ?? NO_DRAFTS)[question.id];
    const after = update(before);
    usePendingUserInputAnswers.setState({
      [draftKey]: { ...all[draftKey], [question.id]: after },
    });
    // An option replaces typed text, which is the user's own words: it waits in that thread.
    const displaced = displacedCustomAnswer(before, after);
    if (displaced === "" || after.selectedOptionValues === undefined) return;
    const composer = useComposerDraftStore.getState();
    composer.setPrompt(
      thread,
      appendUnsentAnswers(composer.getComposerDraft(thread)?.prompt ?? "", [displaced]),
    );
  };

  const submit = async () => {
    if (answers === null || disabled) return;
    setResponding(true);
    setError(null);
    const result = await respond({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, requestId: request.requestId, answers },
    });
    setResponding(false);
    if (result._tag === "Success") {
      clearDraft(draftKey);
    } else if (!isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to submit user input.`,
      );
    }
  };

  return (
    <>
      {request.questions.map((question, index) => {
        const labelId = `${id}-${index}`;
        const draft = drafts[question.id];
        return (
          <div key={question.id} className="flex flex-col gap-2">
            <div id={labelId}>
              <ChatMarkdown
                text={question.question}
                cwd={undefined}
                threadRef={thread}
                lineBreaks
                className="text-sm"
              />
            </div>
            {question.options.length > 0 ? (
              <QuestionOptions
                question={question}
                draft={draft}
                disabled={disabled}
                labelledBy={labelId}
                onToggle={(value) =>
                  change(question, (before) =>
                    togglePendingUserInputOptionSelection(question, before, value),
                  )
                }
              />
            ) : null}
            {question.allowCustomAnswer !== false ? (
              <Textarea
                size="sm"
                rows={1}
                aria-labelledby={labelId}
                disabled={disabled}
                placeholder={
                  question.options.length === 0 ? gt`Type your answer` : gt`Or type a custom answer`
                }
                value={draft?.customAnswer ?? ""}
                onKeyDown={(event) => {
                  if (!isCommentSubmitShortcut(event)) return;
                  // The box takes these keys before the chords on them do.
                  event.preventDefault();
                  event.stopPropagation();
                  if (!event.repeat) void submit();
                }}
                onChange={(event) => {
                  const { value } = event.currentTarget;
                  change(question, (before) =>
                    setPendingUserInputCustomAnswer(question, before, value),
                  );
                }}
              />
            ) : null}
          </div>
        );
      })}
      {live ? null : (
        <p className="text-warning">
          <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button
        size="xs"
        className="self-start"
        disabled={disabled || answers === null}
        onClick={() => void submit()}
      >
        {request.questions.length === 1 ? <T>Submit answer</T> : <T>Submit answers</T>}
      </Button>
    </>
  );
}

function RelayedQuestionCard({
  question,
  threadRef,
  onOpenThread,
}: {
  question: RelayedQuestion;
  threadRef: ScopedThreadRef;
  onOpenThread: OpenThread;
}) {
  const gt = useGT();
  const { thread, title, state } = question;
  const canRemove = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const remove = useAtomCommand(threadEnvironment.removeRelayedQuestion);
  // A link to a machine this browser is not connected to opens through the one that links to it.
  const source =
    state.type === "unreachable" ? null : (
      <InlineButton onClick={() => onOpenThread(thread.threadId, thread.environmentId)}>
        {title}
      </InlineButton>
    );
  return (
    <section
      aria-label={gt`Question from ${{ title }}`}
      className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        {source === null ? (
          <div className="min-w-0">
            <p className="font-medium">
              <T>A thread on a machine you are not connected to asked a question</T>
            </p>
            <ChatMarkdown
              text={formatThreadLink(thread, title)}
              cwd={undefined}
              threadRef={threadRef}
              className="text-xs"
            />
          </div>
        ) : (
          <p className="min-w-0 font-medium wrap-anywhere">
            <T>
              Question from <Var>{source}</Var>
            </T>
          </p>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Remove from this thread`}
          title={gt`Remove from this thread`}
          disabled={!canRemove}
          onClick={() =>
            void remove({
              environmentId: threadRef.environmentId,
              input: { threadId: threadRef.threadId, question: question.relay },
            })
          }
        >
          <XIcon />
        </Button>
      </div>
      {state.type === "ready" ? (
        <RelayedQuestionForm thread={thread} request={state.request} />
      ) : state.type === "loading" ? (
        <p className="text-muted-foreground">
          <T>Loading…</T>
        </p>
      ) : state.type === "failed" ? (
        <PendingLoadFailedNotice threadRef={thread} child />
      ) : null}
    </section>
  );
}

/** Other threads' questions this thread's agent put in front of the user, answered where they were asked. */
export function RelayedQuestions({
  threadRef,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef | null;
  onOpenThread: OpenThread;
}) {
  const questions = useAtomValue(relayedQuestionsAtom(threadRef));
  if (threadRef === null || questions.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-96 flex-col gap-2 overflow-auto">
      {questions.map((question) => (
        <RelayedQuestionCard
          key={relayedQuestionKey(question.relay)}
          question={question}
          threadRef={threadRef}
          onOpenThread={onOpenThread}
        />
      ))}
    </div>
  );
}
