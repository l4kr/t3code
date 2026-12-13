import { useGT } from "gt-react-native";
import { View } from "react-native";

import { stepNumber } from "../../lib/numberSteps";
import { AppText } from "./AppText";
import { IconButton } from "./IconButton";
import type { NumberFieldProps } from "./NumberField.types";

export function NumberField(props: NumberFieldProps) {
  const gt = useGT();
  const adjust = (direction: 1 | -1) => {
    if (props.disabled) return;
    const next = stepNumber(props.value, direction, props.step ?? 1, props);
    if (next !== props.value) props.onValueChange(next);
  };

  return (
    <View className="shrink-0 flex-row items-center">
      <View
        pointerEvents="none"
        className="absolute inset-x-0 rounded-full bg-subtle"
        style={{ height: 32 }}
      />
      <IconButton
        icon="minus"
        accessibilityLabel={gt`Decrease ${{ label: props.label }}`}
        disabled={props.disabled || props.value <= props.min}
        onPress={() => adjust(-1)}
      />
      <AppText
        textRole="body"
        className="min-w-8 text-center"
        style={{ fontVariant: ["tabular-nums"] }}
        accessibilityLabel={gt`${{ label: props.label }}: ${{ value: props.formatValue?.(props.value) ?? props.value }}`}
        accessibilityLiveRegion="polite"
      >
        {props.value}
      </AppText>
      <IconButton
        icon="plus"
        accessibilityLabel={gt`Increase ${{ label: props.label }}`}
        disabled={props.disabled || props.value >= props.max}
        onPress={() => adjust(1)}
      />
    </View>
  );
}
