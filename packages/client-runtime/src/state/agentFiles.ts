import {
  AgentFileError,
  type AgentFileContents,
  type AgentFileEntry,
  type AgentFileInput,
  type AgentFilesListResult,
  type EnvironmentId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Atom, AtomRegistry } from "effect/reactivity";
import { msg, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { errorDisplayMessage, type Marked } from "../errors/translatable.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createAgentFileEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  settingsAtom: (environmentId: EnvironmentId) => Atom.Atom<unknown>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-files:list",
    tag: WS_METHODS.agentFilesList,
    staleTimeMs: 5_000,
    refreshIntervalMs: 10_000,
    refreshTrigger: ({ environmentId }) => settingsAtom(environmentId),
  });
  const read = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-files:read",
    tag: WS_METHODS.agentFilesRead,
    staleTimeMs: 0,
    idleTtlMs: 0,
  });
  const reread = (
    target: { readonly environmentId: EnvironmentId; readonly input: AgentFileInput },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      const { environmentId, input } = target;
      registry.refresh(read({ environmentId, input: { id: input.id } }));
      registry.refresh(list({ environmentId, input: {} }));
    });
  const oneAtATime = {
    mode: "singleFlight" as const,
    key: (target: { readonly environmentId: EnvironmentId; readonly input: AgentFileInput }) =>
      JSON.stringify([target.environmentId, target.input.id]),
  };
  return {
    list,
    read,
    write: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-files:write",
      tag: WS_METHODS.agentFilesWrite,
      concurrency: oneAtATime,
      onSuccess: reread,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-files:restore",
      tag: WS_METHODS.agentFilesRestore,
      concurrency: oneAtATime,
      onSuccess: reread,
    }),
    sync: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-files:sync",
      tag: WS_METHODS.agentFilesSync,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(list({ environmentId, input: {} }))),
    }),
  };
}

export const AgentFileDraft = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  contents: Schema.String,
});
export type AgentFileDraft = typeof AgentFileDraft.Type;

export function agentFileEditor(draft: AgentFileDraft | null, file: AgentFileContents | null) {
  const pending = file !== null && draft?.contents === file.contents ? null : draft;
  return {
    text: pending?.contents ?? file?.contents,
    hasDraft: pending !== null,
    changedElsewhere: pending !== null && file !== null && pending.revision !== file.revision,
    save:
      pending === null || file === null
        ? null
        : { contents: pending.contents, revision: file.revision },
    edit: (contents: string, saving: boolean): AgentFileDraft | null =>
      file === null || (!saving && contents === file.contents)
        ? null
        : { contents, revision: pending === null ? file.revision : pending.revision },
  };
}

export const draftAfterSave =
  (saved: string, revision: string | null) =>
  (draft: AgentFileDraft | null): AgentFileDraft | null =>
    draft === null || draft.contents === saved ? null : { contents: draft.contents, revision };

const REASONS: Record<AgentFileError["reason"], Marked> = {
  not_found: msg("This file no longer exists."),
  unreadable: msg("This file could not be read."),
  too_large: msg("This file is too large."),
  unsupported_name: msg("This name does not work on every machine."),
  write_failed: msg("This file could not be saved."),
};
const isAgentFileError = Schema.is(AgentFileError);

export function agentFileErrorText(error: unknown, resolve: M): string {
  if (isAgentFileError(error)) return resolve(REASONS[error.reason]);
  return errorDisplayMessage(error, resolve) ?? resolve(REASONS.write_failed);
}

export const agentFileProblemText = (
  problem: NonNullable<AgentFileEntry["problem"]>,
  resolve: M,
): string => resolve(REASONS[problem]);

export const agentFileLabel = ({ agent, kind, name }: AgentFileEntry): string =>
  kind === "skill" ? `${name} · ${agent}` : `${agent} · ${name}`;

const PEER_STATUS: Record<
  Exclude<AgentFilesListResult["peers"][number]["status"], "synced">,
  Marked
> = {
  waiting: msg("Waiting to sync"),
  incomplete: msg("Some files did not sync"),
  off_there: msg("Sync is off on that machine"),
  needs_full_access: msg("Needs a link with full access"),
  needs_update: msg("Needs an l4code update"),
  unreachable: msg("Unreachable"),
};

export function agentFileSyncLines(
  { enabled, entries, peers }: AgentFilesListResult,
  resolve: M,
): ReadonlyArray<string> {
  if (!enabled) return [];
  if (peers.length === 0) return [resolve(msg("No linked machines"))];
  const behind = peers.flatMap(({ label, status }) =>
    status === "synced" ? [] : [`${label}: ${resolve(PEER_STATUS[status])}`],
  );
  const problems = entries.flatMap(({ path, problem }) =>
    problem === null ? [] : [`${path}: ${agentFileProblemText(problem, resolve)}`],
  );
  const lines = [...behind, ...problems];
  return lines.length > 0 ? lines : [resolve(msg("Synced"))];
}
