import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { VcsReleaseQueueInput, VcsReleaseQueueResult } from "@t3tools/contracts";

export type StageProposal = {
  readonly replacing: boolean;
  readonly files: readonly string[];
};
export type StageChoice = readonly string[] | null;

export function stageSelection(
  thread: EnvironmentThreadShell,
  result: VcsReleaseQueueResult,
  selection?: readonly string[],
) {
  const { inspection, queue } = result;
  if (!inspection?.files.length) return null;
  const included = selection ? new Set(selection) : null;
  const files = included ? inspection.files.filter((file) => included.has(file)) : inspection.files;
  if (!files.length || (included && included.size !== files.length)) return null;
  return {
    kind: "stage" as const,
    ...inspection,
    files,
    threadId: thread.id,
    title: thread.title,
    expected: queue.staged.find((item) => item.threadId === thread.id)?.revision ?? null,
  };
}

export async function stageReview(input: {
  thread: EnvironmentThreadShell;
  cwd: string;
  whole?: boolean;
  focused: () => boolean;
  change: (command: {
    environmentId: EnvironmentThreadShell["environmentId"];
    input: VcsReleaseQueueInput;
  }) => Promise<AtomCommandResult<VcsReleaseQueueResult, unknown>>;
  confirm: (proposal: StageProposal) => Promise<StageChoice>;
  failed: (cause: unknown) => void;
  empty: () => void;
}) {
  const { thread, cwd } = input;
  const run = async (action: VcsReleaseQueueInput["action"]) => {
    const result = await input.change({
      environmentId: thread.environmentId,
      input: { cwd, action },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value;
  };
  try {
    if (input.whole) {
      await run({ kind: "mark", threadId: thread.id, title: thread.title || cwd });
      return "all" as const;
    }
    const inspected = await run({ kind: "inspect" });
    if (!input.focused()) return null;
    const stage = stageSelection(thread, inspected);
    if (!stage) {
      input.empty();
      return null;
    }
    const choice = await input.confirm({
      files: stage.files,
      replacing: stage.expected !== null,
    });
    if (!choice || !input.focused()) return null;
    const action = stageSelection(thread, inspected, choice);
    if (!action) return null;
    const saved = await run(action);
    if (!saved.queue.staged.some((item) => item.threadId === thread.id)) return null;
    return action.files.length === stage.files.length ? ("all" as const) : ("some" as const);
  } catch (cause) {
    input.failed(cause);
    return null;
  }
}
