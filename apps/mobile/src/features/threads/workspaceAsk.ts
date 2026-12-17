import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { askThreadId } from "@t3tools/client-runtime/state/threads";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import {
  MessageId,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

export function askInput(
  thread: { readonly modelSelection: ModelSelection },
  projectId: ProjectId,
  query: string,
  uuid: () => string,
) {
  const text = query.trim();
  const title = Array.from(text.replace(/\s+/g, " ")).slice(0, 80).join("");
  const settings = {
    modelSelection: thread.modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdAt: new Date().toISOString(),
  } as const;
  return {
    ...settings,
    creationSource: "mobile" as const,
    threadId: askThreadId(uuid()),
    titleSeed: title,
    resendUntilAnswered: true,
    message: { messageId: MessageId.make(uuid()), role: "user" as const, text, attachments: [] },
    bootstrap: {
      createThread: { ...settings, projectId, title, branch: null, worktreePath: null },
    },
  };
}

export async function askFromThread(input: {
  environmentId: EnvironmentId;
  thread: { readonly modelSelection: ModelSelection };
  text: string;
  uuid: () => string;
  lock: { current: boolean };
  focused: () => boolean;
  scratch: () => Promise<AtomCommandResult<{ id: ProjectId }, unknown>>;
  launch: (command: ReturnType<typeof askInput>) => Promise<AtomCommandResult<unknown, unknown>>;
  failed: (cause: unknown) => void;
  open: (id: ThreadId, title: string) => void;
}) {
  if (!input.text.trim() || input.lock.current || !input.focused()) return;
  input.lock.current = true;
  try {
    const scratch = await input.scratch();
    if (scratch._tag === "Failure") throw squashAtomCommandFailure(scratch);
    if (!input.focused()) return;
    const turn = askInput(input.thread, scratch.value.id, input.text, input.uuid);
    const started = await input.launch(turn);
    if (started._tag === "Failure") throw squashAtomCommandFailure(started);
    askDrafts.sent(input.environmentId, input.text);
    askDrafts.select(input.environmentId, turn.threadId);
    if (input.focused()) input.open(turn.threadId, turn.titleSeed);
  } catch (cause) {
    input.failed(cause);
  } finally {
    input.lock.current = false;
  }
}

type AskHost = { readonly environmentId: EnvironmentId; readonly label: string };

export function askHosts(
  environments: readonly Pick<
    WorkspaceEnvironment,
    "environmentId" | "environmentLabel" | "isEnabled" | "connectionState"
  >[],
  available: (id: EnvironmentId) => boolean,
) {
  const ready = environments.filter(
    (entry) =>
      entry.isEnabled && entry.connectionState === "connected" && available(entry.environmentId),
  );
  return ready.map(({ environmentId, environmentLabel }) => ({
    environmentId,
    label: ready.some(
      (entry) =>
        entry.environmentId !== environmentId && entry.environmentLabel === environmentLabel,
    )
      ? [environmentLabel, environmentId].join(" · ")
      : environmentLabel,
  }));
}

type AskSession = Parameters<typeof askFromThread>[0];
export type HomeAsk = Pick<AskSession, "uuid" | "focused" | "lock" | "failed"> & {
  hosts: readonly AskHost[];
  query: string;
  prompt: (
    hosts: readonly AskHost[],
    initial: string,
    confirm: (text: string, environmentId: EnvironmentId) => Promise<void>,
  ) => void;
  model: (id: EnvironmentId) => ModelSelection | null;
  scratch: (id: EnvironmentId) => ReturnType<AskSession["scratch"]>;
  launch: (
    id: EnvironmentId,
    turn: ReturnType<typeof askInput>,
  ) => ReturnType<AskSession["launch"]>;
  open: (id: EnvironmentId, threadId: ThreadId, title: string) => void;
};

export function askFromHome(input: HomeAsk) {
  if (input.lock.current || !input.focused() || input.hosts.length === 0) return;
  input.prompt(input.hosts, input.query, async (text, environmentId) => {
    if (
      !input.focused() ||
      !text.trim() ||
      input.lock.current ||
      !input.hosts.some((host) => host.environmentId === environmentId)
    )
      return;
    const modelSelection = input.model(environmentId);
    if (!modelSelection) {
      input.failed(null);
      return;
    }
    await askFromThread({
      environmentId,
      thread: { modelSelection },
      text,
      uuid: input.uuid,
      lock: input.lock,
      focused: input.focused,
      scratch: () => input.scratch(environmentId),
      launch: (turn) => input.launch(environmentId, turn),
      open: (threadId, title) => input.open(environmentId, threadId, title),
      failed: input.failed,
    });
  });
}

export function createAskDrafts() {
  const drafts = new Map<EnvironmentId, string>();
  let recent: EnvironmentId | undefined;
  const selected = new Map<EnvironmentId, ThreadId>();
  return {
    recent: () => recent,
    activate: (host: EnvironmentId) => {
      recent = host;
    },
    initial: (host: EnvironmentId, query: string) => drafts.get(host) ?? query,
    edit: (host: EnvironmentId, text: string) => {
      recent = host;
      if (text) drafts.set(host, text);
      else drafts.delete(host);
    },
    sent: (host: EnvironmentId, text: string) => {
      if (drafts.get(host) === text) drafts.delete(host);
    },
    select: (host: EnvironmentId, id: ThreadId) => {
      recent = host;
      selected.set(host, id);
    },
    selected: (host: EnvironmentId) => selected.get(host),
  };
}
export const askDrafts = createAskDrafts();

export function askHistoryRows(
  history: readonly EnvironmentThreadShell[],
  host: EnvironmentId,
  selected: ThreadId | undefined,
) {
  return history
    .filter((thread) => thread.environmentId === host)
    .map((thread) => {
      const request = resolveThreadRequest(thread);
      const status =
        request === "approval"
          ? ("approval" as const)
          : request || thread.hasActionableProposedPlan
            ? ("input" as const)
            : thread.latestRun?.status === "failed" || thread.runtime?.status === "failed"
              ? ("failed" as const)
              : null;
      return {
        thread,
        userOnlyId:
          request && thread.source.pendingRuntimeRequest?.userOnly
            ? thread.source.pendingRuntimeRequest.id
            : null,
        requestId:
          request && !thread.source.pendingRuntimeRequest?.userOnly
            ? (thread.source.pendingRuntimeRequest?.id ?? null)
            : null,
        status,
        rank: thread.id === selected ? 0 : status === null ? 3 : status === "failed" ? 2 : 1,
      };
    })
    .sort((a, b) => a.rank - b.rank || b.thread.updatedAt.localeCompare(a.thread.updatedAt));
}
