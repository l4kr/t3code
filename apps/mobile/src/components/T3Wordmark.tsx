import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94.3941 / 56.96;
  return (
    <Svg
      accessibilityLabel="l4code"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="21.25 34.56 85.5 56"
    >
      <ThemedPath
        d="M21.25 90.56V34.56H34.21V80H60.25V90.56ZM63.75 78.8V70.08L83.85 34.56H96.4L77.34 68.24H87.61V57.76H100.25V68.24H106.75V78.8H100.25V90.56H87.61V78.8Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
