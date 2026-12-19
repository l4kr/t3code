import { useMemo, useState } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { askDrafts, askHistoryRows, type HomeAsk } from "./workspaceAsk";

export type AskSheet = {
  kind: "ask";
  title: string;
  environmentId: EnvironmentId;
  initial: string;
  current?: ThreadId | undefined;
  hosts?: HomeAsk["hosts"];
  send: (text: string, host: EnvironmentId) => void;
  resume: (thread: EnvironmentThreadShell) => void;
};
export type WorkspaceSheet = AskSheet;
export type CloseSheet = (next?: () => void) => void;

export function useAskSheet(
  sheet: AskSheet,
  history: readonly EnvironmentThreadShell[],
  close: CloseSheet,
) {
  const [environmentId, selectHost] = useState(
    () =>
      sheet.hosts?.find((host) => host.environmentId === askDrafts.recent())?.environmentId ??
      sheet.environmentId,
  );
  const [text, setText] = useState(() => askDrafts.initial(environmentId, sheet.initial));
  const selected = sheet.current ?? askDrafts.selected(environmentId);
  const rows = useMemo(
    () => askHistoryRows(history, environmentId, selected),
    [history, environmentId, selected],
  );
  const [active, setActive] = useState<ReturnType<typeof askHistoryRows>[number] | null>(null);
  const [limit, setLimit] = useState(20);
  const hosts = useMemo(
    () =>
      sheet.hosts?.map((host) => {
        const count = askHistoryRows(history, host.environmentId, undefined).filter(
          (row) => row.status !== null,
        ).length;
        return { ...host, label: count ? host.label + " · " + count : host.label };
      }) ?? [],
    [history, sheet.hosts],
  );
  return {
    environmentId,
    hosts,
    active:
      (active?.requestId || active?.userOnlyId) &&
      rows.some(
        (row) =>
          row.requestId === active.requestId &&
          row.userOnlyId === active.userOnlyId &&
          row.thread.id === active.thread.id,
      )
        ? active
        : null,
    respond: setActive,
    switchHost: (id: EnvironmentId) => {
      if (id === environmentId) return;
      selectHost(id);
      askDrafts.activate(id);
      setText(askDrafts.initial(id, sheet.initial));
      setLimit(20);
    },
    text,
    edit: (value: string) => {
      askDrafts.edit(environmentId, value);
      setText(value);
    },
    send: () => {
      if (!text.trim()) return;
      askDrafts.edit(environmentId, text);
      close(() => sheet.send(text, environmentId));
    },
    rows: rows.slice(0, limit),
    more: rows.length > limit ? () => setLimit(limit + 20) : null,
    resume: (thread: EnvironmentThreadShell) => {
      askDrafts.select(environmentId, thread.id);
      close(() => sheet.resume(thread));
    },
  };
}
