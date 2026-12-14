import {
  characterWidth,
  type TerminalSpan,
  terminalOutputSpans,
} from "@t3tools/shared/terminalOutput";

export interface CommandOutputSpan extends TerminalSpan {
  readonly key: number;
}

export interface CommandOutputLine {
  readonly key: string;
  readonly spans: ReadonlyArray<CommandOutputSpan>;
}

const MESLO_ADVANCE_EM = 1233 / 2048;

export function commandOutputColumns(width: number, fontSize: number): number {
  return Math.max(1, Math.floor(width / (fontSize * MESLO_ADVANCE_EM)));
}

function wrapLine(
  spans: ReadonlyArray<TerminalSpan>,
  columns: number,
): Array<Array<CommandOutputSpan>> {
  const rows: Array<Array<CommandOutputSpan>> = [[]];
  let column = 0;
  for (const span of spans) {
    let text = "";
    let start = column;
    for (const character of span.text) {
      const width = characterWidth(character);
      if (column + width > columns && column > 0) {
        if (text.length > 0) rows.at(-1)!.push({ text, style: span.style, key: start });
        rows.push([]);
        text = "";
        column = 0;
        start = 0;
      }
      text += character;
      column += width;
    }
    if (text.length > 0) rows.at(-1)!.push({ text, style: span.style, key: start });
  }
  return rows;
}

export function commandOutputLines(
  text: string,
  palette: ReadonlyArray<string>,
  maxRows: number,
  columns = Number.POSITIVE_INFINITY,
): { readonly lines: ReadonlyArray<CommandOutputLine>; readonly clipped: boolean } {
  const raw = text.split("\n");
  while (raw.length > 1 && raw.at(-1) === "") raw.pop();
  const first = Math.max(0, raw.length - maxRows);
  const lines: Array<Array<TerminalSpan>> = [[]];
  for (const span of terminalOutputSpans(raw.slice(first).join("\n"), palette)) {
    span.text.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part.length > 0) lines.at(-1)!.push({ text: part, style: span.style });
    });
  }
  const rows: Array<CommandOutputLine> = [];
  for (let line = lines.length - 1; line >= 0; line--) {
    const wrapped = wrapLine(lines[line]!, columns);
    for (let row = wrapped.length - 1; row >= 0; row--) {
      if (rows.length === maxRows) return { lines: rows, clipped: true };
      rows.unshift({ key: `${first + line}:${row}`, spans: wrapped[row]! });
    }
  }
  return { lines: rows, clipped: first > 0 };
}
