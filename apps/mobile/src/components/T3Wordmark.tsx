import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 440 / 480;
  return (
    <Svg
      accessibilityLabel="MearCode"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="292 272 440 480"
    >
      <ThemedPath
        d="M292 752V272H402L512 472L622 272H732V752H632V442L547 597H477L392 442V752H292Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
