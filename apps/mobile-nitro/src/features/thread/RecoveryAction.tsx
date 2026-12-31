import { Text } from "nitro-ui-renderer";

import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export function RecoveryAction(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{ minHeight: 44, justifyContent: "center" }}
    >
      <Text
        fontSize={14}
        fontWeight="medium"
        color={props.disabled ? theme.muted : theme.primaryText}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
