import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type RelayedQuestion,
  relayedQuestionKey,
} from "@t3tools/client-runtime/state/relayed-questions";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { relayedQuestionsAtom } from "../../state/relayedQuestions.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { MessageMarkdown } from "./MessageMarkdown.tsx";
import { PendingUserInputCard } from "./RequestCards.tsx";
import { PendingLoadFailedNotice } from "./WaitingRequestCards.tsx";

function RelayedQuestionCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly question: RelayedQuestion;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { threadRef, question } = props;
  const { thread, title, state } = question;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const canRemove = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={13} fontWeight="bold" color={theme.foreground} layout={{ paddingLeft: 4 }}>
        {state.type === "unreachable"
          ? m(msg("A thread on a machine you are not connected to asked a question"))
          : m(msg("Question from another thread"))}
      </Text>
      {/* The link opens the thread that asked, also through a machine that links to it. */}
      <MessageMarkdown threadRef={threadRef} text={formatThreadLink(thread, title)} />
      {state.type === "ready" ? (
        <PendingUserInputCard
          threadRef={thread}
          request={state.request}
          canOperate={canOperate}
          onStop={null}
          composerShowsStop
          dismissible={false}
        />
      ) : state.type === "failed" ? (
        <PendingLoadFailedNotice threadRef={thread} child />
      ) : state.type === "loading" ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("Loading…"))}
        </Text>
      ) : null}
      <Button
        label={m(msg("Remove from this thread"))}
        tone="text"
        fullWidth
        disabled={!canRemove}
        onPress={() =>
          void runAtomCommand(appAtomRegistry, threadEnvironment.removeRelayedQuestion, {
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, question: question.relay },
          })
        }
      />
    </View>
  );
}

/** Other threads' questions this thread's agent put in front of the user, answered where they were asked. */
export function RelayedQuestions(props: { readonly threadRef: ScopedThreadRef }) {
  const questions = useAtomValue(relayedQuestionsAtom(props.threadRef));
  const [only] = questions;
  if (only === undefined) return null;
  if (questions.length === 1) {
    return <RelayedQuestionCard threadRef={props.threadRef} question={only} />;
  }
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="never"
      isNestedScrollingEnabled
      layout={{ maxHeight: 360 }}
    >
      <ScrollViewContent layout={{ gap: 10 }}>
        {questions.map((question) => (
          <RelayedQuestionCard
            key={relayedQuestionKey(question.relay)}
            threadRef={props.threadRef}
            question={question}
          />
        ))}
      </ScrollViewContent>
    </ScrollView>
  );
}
