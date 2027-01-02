import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { threadReferenceRef } from "@t3tools/client-runtime/thread-origin";
import {
  type getQuestionAnswerHistory,
  type questionAnswerer,
  questionAnswererLabel,
} from "@t3tools/client-runtime/work-log/user-input";
import { useMessages } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { assetImageSource } from "../../lib/assetImageSource";
import { useAssetUrl } from "../../state/assets";
import { useQuietThreadShell } from "../../state/entities";

function AnswerFile(props: {
  environmentId: EnvironmentId;
  attachment: UserInputAttachments[string][number];
}) {
  const resource = { _tag: "attachment", attachmentId: props.attachment.id } as const;
  const url = useAssetUrl(props.environmentId, resource);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.attachment.name}
      disabled={!url}
      onPress={() => {
        if (url) void tryOpenExternalUrl(url);
      }}
      className="gap-1"
    >
      {props.attachment.type === "image" && url ? (
        <Image
          source={assetImageSource(props.environmentId, resource, url)}
          cachePolicy="memory-disk"
          style={{ width: 160, height: 96 }}
          contentFit="contain"
        />
      ) : null}
      <Text className="text-sm text-foreground underline">{props.attachment.name}</Text>
    </Pressable>
  );
}

export function QuestionAnswerHistory(props: {
  environmentId: EnvironmentId;
  entries: ReturnType<typeof getQuestionAnswerHistory>["entries"];
  answerer: ReturnType<typeof questionAnswerer>;
}) {
  const shell = useQuietThreadShell(
    props.answerer?.kind === "thread"
      ? threadReferenceRef(props.answerer.reference, props.environmentId)
      : null,
  );
  const answeredBy = questionAnswererLabel(props.answerer, shell?.title, useMessages());
  return (
    <View className="ms-8 gap-2 pt-1.5">
      {props.entries.map(({ id, question, text, attachments }) => (
        <View key={id} className="gap-1">
          {question ? <Text className="text-sm text-foreground-muted">{question}</Text> : null}
          {text ? <Text className="ms-3 text-sm text-foreground">{text}</Text> : null}
          {attachments.map((attachment) => (
            <AnswerFile
              key={attachment.id}
              environmentId={props.environmentId}
              attachment={attachment}
            />
          ))}
        </View>
      ))}
      {answeredBy === null ? null : (
        <Text className="text-xs text-foreground-muted">{answeredBy}</Text>
      )}
    </View>
  );
}
