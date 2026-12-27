import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type RelayedQuestion,
  relayedQuestionKey,
} from "@t3tools/client-runtime/state/relayed-questions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ScrollView, type TextInputInstance, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentScope } from "../../state/session";
import { relayedQuestionsAtom } from "../../state/relayed-questions";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRelayedQuestionAnswer } from "../../state/use-selected-thread-requests";
import { PendingUserInputQuestions, QuestionText } from "./PendingUserInputCard";
import { PendingLoadFailedNotice } from "./WaitingRequestCards";

function TypedAnswer(props: {
  readonly value: string;
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly onChangeText: (text: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const inputRef = useRef<TextInputInstance>(null);
  const nativeText = useRef(props.value);
  const focused = useRef(false);
  // A controlled value drops iOS's pending autocorrection, so the input owns its text.
  const [initialText] = useState(props.value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes an option selection's cleared draft into the uncontrolled native input
  useEffect(() => {
    if (props.value !== "" || nativeText.current === "") return;
    nativeText.current = "";
    inputRef.current?.clear();
  }, [props.value]);
  const releaseFocus = useEffectEvent(() => {
    if (focused.current) props.onFocusChange(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases keyboard ownership on unmount, since an unmounted native input never emits blur
  useEffect(() => () => releaseFocus(), []);
  const setFocused = (next: boolean) => {
    focused.current = next;
    props.onFocusChange(next);
  };
  return (
    <AppTextInput
      ref={inputRef}
      multiline
      editable={!props.disabled}
      defaultValue={initialText}
      placeholder={props.placeholder}
      onChangeText={(text) => {
        nativeText.current = text;
        props.onChangeText(text);
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    />
  );
}

function RelayedQuestionForm(props: {
  readonly thread: ScopedThreadRef;
  readonly request: ThreadPendingUserInput;
  readonly onInputFocusChange: (focused: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { thread, request } = props;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const answer = useRelayedQuestionAnswer(thread, request);
  const [error, setError] = useState<string | null>(null);
  const live = request.responseCapability !== "not_resumable";
  const disabled = !canOperate || !live || answer.responding || request.cut === true;
  const submit = async () => {
    setError(null);
    const result = await answer.submit();
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    setError(
      errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
        gt`Failed to submit user input.`,
    );
  };
  return (
    <>
      {live ? null : (
        <AppText className="font-sans text-sm text-foreground-muted">
          <T>
            The provider process for this request is no longer available. Interrupt or restart the
            run to continue.
          </T>
        </AppText>
      )}
      <PendingUserInputQuestions
        environmentId={thread.environmentId}
        threadId={thread.threadId}
        workspaceRoot={null}
        pendingUserInput={request}
        drafts={answer.drafts}
        disabled={disabled}
        onSelectOption={(_requestId, question, value) => answer.selectOption(question, value)}
        renderCustomAnswer={(question, draft) => (
          <TypedAnswer
            value={draft?.customAnswer ?? ""}
            disabled={disabled}
            placeholder={
              question.options.length === 0 ? gt`Type your answer` : gt`Or type a custom answer`
            }
            onChangeText={(text) => answer.changeCustomAnswer(question, text)}
            onFocusChange={props.onInputFocusChange}
          />
        )}
      />
      {error === null ? null : (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      )}
      <Button
        label={request.questions.length === 1 ? gt`Submit answer` : gt`Submit answers`}
        fullWidth
        tone={answer.answers ? "primary" : "secondary"}
        disabled={disabled || answer.answers === null}
        onPress={() => void submit()}
      />
    </>
  );
}

function RelayedQuestionCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly question: RelayedQuestion;
  readonly onInputFocusChange: (focused: boolean) => void;
}) {
  const gt = useGT();
  const { threadRef, question } = props;
  const { thread, title, state } = question;
  const canRemove = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const remove = useAtomCommand(
    threadEnvironment.removeRelayedQuestion,
    "relayed question removal",
  );
  return (
    <View className="mx-3.5 my-2 gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <AppText className="font-t3-bold text-sm text-foreground">
        {state.type === "unreachable" ? (
          <T>A thread on a machine you are not connected to asked a question</T>
        ) : (
          <T>Question from another thread</T>
        )}
      </AppText>
      {/* The link opens the thread that asked, also through a machine that links to it. */}
      <QuestionText
        markdown={formatThreadLink(thread, title)}
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        workspaceRoot={null}
        setDirection={undefined}
      />
      {state.type === "ready" ? (
        <RelayedQuestionForm
          thread={thread}
          request={state.request}
          onInputFocusChange={props.onInputFocusChange}
        />
      ) : state.type === "loading" ? (
        <AppText className="font-sans text-sm text-foreground-muted">
          <T>Loading…</T>
        </AppText>
      ) : state.type === "failed" ? (
        <PendingLoadFailedNotice threadRef={thread} child />
      ) : null}
      <Button
        label={gt`Remove from this thread`}
        tone="text"
        fullWidth
        disabled={!canRemove}
        onPress={() =>
          void remove({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, question: question.relay },
          })
        }
      />
    </View>
  );
}

/** Other threads' questions this thread's agent put in front of the user, answered where they were asked. */
export function RelayedQuestions(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly maxHeight: DerivedValue<number>;
  readonly onInputFocusChange: (focused: boolean) => void;
}) {
  const { threadRef, maxHeight } = props;
  const questions = useAtomValue(relayedQuestionsAtom(threadRef));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: maxHeight.value }));
  if (threadRef === null || questions.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        {questions.map((question) => (
          <RelayedQuestionCard
            key={relayedQuestionKey(question.relay)}
            threadRef={threadRef}
            question={question}
            onInputFocusChange={props.onInputFocusChange}
          />
        ))}
      </ScrollView>
    </Animated.View>
  );
}
