import { attachedReleaseTarget } from "@t3tools/client-runtime/release-batch";
import type { ThreadRepositoryAttachment } from "@t3tools/contracts";

export type AttachedGitSelection = { readonly attachmentId: string; readonly cwd: string };

export function attachedGitTarget(
  input: Omit<Parameters<typeof attachedReleaseTarget>[0], "attachment"> & {
    selection: AttachedGitSelection;
    attachments: readonly ThreadRepositoryAttachment[];
  },
) {
  const attachment = input.attachments.find(
    (item) => item.attachmentId === input.selection.attachmentId,
  );
  if (!attachment || attachment.worktreePath !== input.selection.cwd) return null;
  const target = attachedReleaseTarget({ ...input, attachment });
  return target ? { ...target, branch: attachment.branch, selection: input.selection } : null;
}
