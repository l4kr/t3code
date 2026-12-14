import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useMemo } from "react";
import { type FontAsset, Text, View } from "nitro-ui-renderer";

import mesloRegular from "../../assets/fonts/MesloLGS-NF-Regular.ttf";
import { useMessages } from "../../i18n/messages.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { serverEnvironment } from "../../state/server.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { useTheme } from "../../ui/theme.ts";
import { getMobileTerminalTheme } from "../terminal/terminalTheme.ts";
import {
  type CommandOutputSpan,
  commandOutputColumns,
  commandOutputLines,
} from "./commandOutput.logic.ts";

const TAIL_ROWS = 10;
const PADDING_X = 12;
const BORDER = 1;

interface OutputFont {
  readonly font: FontAsset;
  readonly fontSize: number;
  readonly lineHeight: number;
}

export function useCommandOutputStreaming(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.commandOutputStreaming === true,
  );
}

export function CommandOutput(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly width: number;
}) {
  const appearance = useTheme().appearance;
  const m = useMessages();
  const typography = useAppearanceTypography();
  const themeId = useAtomValue(preferencesAtom, (preferences) =>
    appearance === "dark" ? preferences.darkThemeId : preferences.lightThemeId,
  );
  const terminal = getMobileTerminalTheme(themeId, appearance);
  const result = useAtomValue(
    orchestrationEnvironment.v2.commandOutput({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId },
    }),
  );
  const view = AsyncResult.getOrElse(result, () => null);
  const text = view?.output.text ?? "";
  const fontSize = typography.appearance.terminalFontSize;
  const columns = commandOutputColumns(props.width - 2 * (PADDING_X + BORDER), fontSize);
  const { lines, clipped } = useMemo(
    () => commandOutputLines(text, terminal.palette, TAIL_ROWS, columns),
    [text, terminal.palette, columns],
  );
  const message =
    text.length > 0
      ? null
      : AsyncResult.isFailure(result)
        ? m(msg("Couldn't load output."))
        : view === null
          ? m(msg("Loading output…"))
          : view.running
            ? null
            : m(msg("No output."));
  if (text.length === 0 && message === null) return null;
  const font: OutputFont = {
    font: typography.monoFont ?? mesloRegular,
    fontSize,
    lineHeight: Math.round(fontSize * 1.45),
  };
  return (
    <View
      layout={{
        paddingTop: 10,
        paddingBottom: 10,
        paddingLeft: PADDING_X,
        paddingRight: PADDING_X,
        borderWidth: BORDER,
        overflow: "hidden",
      }}
      style={{ background: terminal.background, borderColor: terminal.border, cornerRadius: 10 }}
    >
      {message !== null || clipped || view?.output.truncated ? (
        <Text {...font} color={terminal.mutedForeground}>
          {message ?? "…"}
        </Text>
      ) : null}
      {lines.map((line) => (
        <OutputLine key={line.key} spans={line.spans} font={font} color={terminal.foreground} />
      ))}
    </View>
  );
}

function OutputLine(props: {
  readonly spans: ReadonlyArray<CommandOutputSpan>;
  readonly font: OutputFont;
  readonly color: string;
}) {
  const span = (part: CommandOutputSpan) => (
    <Text
      key={part.key}
      {...props.font}
      color={part.style?.color ?? props.color}
      numberOfLines={1}
      style={{
        ...(part.style?.backgroundColor === undefined
          ? {}
          : { background: part.style.backgroundColor }),
        ...(part.style?.opacity === undefined ? {} : { opacity: part.style.opacity }),
      }}
    >
      {part.text}
    </Text>
  );
  if (props.spans.length === 0) return span({ text: " ", style: null, key: 0 });
  if (props.spans.length === 1) return span(props.spans[0]!);
  return <View layout={{ flexDirection: "row" }}>{props.spans.map(span)}</View>;
}
