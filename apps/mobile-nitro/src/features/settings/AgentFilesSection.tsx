import { useAtomValue } from "@effect/atom-react";
import {
  type AgentFileDraft,
  agentFileEditor,
  draftAfterSave,
  agentFileErrorText,
  agentFileLabel,
  agentFileProblemText,
  agentFileSyncLines,
} from "@t3tools/client-runtime/state/agentFiles";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type AgentFileEntry,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { agentFileEnvironment } from "../../state/agentFiles.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Markdown } from "../markdown/Markdown.tsx";
import { ActionRow, ChoiceRow, FieldRow, Note, TextBlock } from "./controls.tsx";

const draftAtom = Atom.family((_key: string) =>
  Atom.make<AgentFileDraft | null>(null).pipe(Atom.keepAlive),
);

export function AgentFilesSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const supported =
    useAtomValue(environmentPresentations.presentationAtom(environmentId))?.serverConfig
      ?.environment.capabilities.linkAgentFiles === true;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [open, setOpen] = useState(false);
  if (!supported || !canRead) return null;
  return (
    <GroupedSection title={m(msg("Instructions and skills"))}>
      <SyncStatus environmentId={environmentId} />
      {open ? (
        <Files environmentId={environmentId} />
      ) : (
        <ActionRow icon="doc.text" title={m(msg("Edit files"))} onPress={() => setOpen(true)} />
      )}
    </GroupedSection>
  );
}

function SyncStatus({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const result = useAtomValue(agentFileEnvironment.list({ environmentId, input: {} }));
  const files = AsyncResult.getOrElse(result, () => null);
  const canSync = useAtomValue(agentFileEnvironment.sync.permissionAtom(environmentId));
  const [syncing, setSyncing] = useState(false);
  const lines = files === null ? [] : agentFileSyncLines(files, m);
  if (files === null || lines.length === 0) return null;
  return (
    <>
      <TextBlock lines={lines} />
      {canSync && files.peers.length > 0 ? (
        <ActionRow
          icon="arrow.triangle.2.circlepath"
          title={m(msg("Sync now"))}
          busyTitle={m(msg("Syncing…"))}
          busy={syncing}
          onPress={() => {
            setSyncing(true);
            void runAtomCommand(appAtomRegistry, agentFileEnvironment.sync, {
              environmentId,
              input: {},
            }).finally(() => setSyncing(false));
          }}
        />
      ) : null}
    </>
  );
}

function Files({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const result = useAtomValue(agentFileEnvironment.list({ environmentId, input: {} }));
  const entries = AsyncResult.getOrElse(result, () => null)?.entries ?? [];
  const [selected, select] = useState<string | null>(null);
  const entry = entries.find(({ id }) => id === selected);
  if (entry !== undefined) {
    return (
      <>
        <ActionRow icon="chevron.left" title={agentFileLabel(entry)} onPress={() => select(null)} />
        <AgentFileView key={entry.id} environmentId={environmentId} entry={entry} />
      </>
    );
  }
  return (
    <>
      {AsyncResult.isFailure(result) ? (
        <Note tone="danger">{agentFileErrorText(Cause.squash(result.cause), m)}</Note>
      ) : null}
      {entries.map((item) => (
        <ChoiceRow
          key={item.id}
          title={agentFileLabel(item)}
          {...(item.kind === "skill" && !item.exists ? { description: m(msg("Deleted")) } : {})}
          selected={false}
          onPress={() => select(item.id)}
        />
      ))}
    </>
  );
}

function AgentFileView({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: AgentFileEntry;
}) {
  const m = useMessages();
  const { id } = entry;
  const drafts = draftAtom(JSON.stringify([environmentId, id]));
  const draft = useAtomValue(drafts);
  const setDraft = (next: AgentFileDraft | null) => appAtomRegistry.set(drafts, next);
  const result = useAtomValue(agentFileEnvironment.read({ environmentId, input: { id } }));
  const editor = agentFileEditor(
    draft,
    AsyncResult.getOrElse(result, () => null),
  );
  const canWrite = useAtomValue(agentFileEnvironment.write.permissionAtom(environmentId));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const deleted = entry.kind === "skill" && !entry.exists;
  const problem =
    failure ??
    (entry.problem === null ? null : agentFileProblemText(entry.problem, m)) ??
    (AsyncResult.isFailure(result) ? agentFileErrorText(Cause.squash(result.cause), m) : null) ??
    (editor.changedElsewhere
      ? m(msg("This file changed while you were editing. Saving replaces the newer version."))
      : null);

  const save = async () => {
    const change = editor.save;
    if (change === null) return;
    setBusy(true);
    setFailure(null);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      agentFileEnvironment.write,
      { environmentId, input: { id, ...change } },
      { reportFailure: false },
    );
    setBusy(false);
    if (outcome._tag === "Success") {
      if (outcome.value.status !== "saved") return;
      const next = draftAfterSave(
        change.contents,
        outcome.value.revision,
      )(appAtomRegistry.get(drafts));
      if (next === null) setEditing(false);
      setDraft(next);
    } else if (!isAtomCommandInterrupted(outcome)) {
      setFailure(agentFileErrorText(squashAtomCommandFailure(outcome), m));
    }
  };
  const restore = async () => {
    setBusy(true);
    setEditing(false);
    setFailure(null);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      agentFileEnvironment.restore,
      { environmentId, input: { id } },
      { reportFailure: false },
    );
    setBusy(false);
    if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
      setFailure(agentFileErrorText(squashAtomCommandFailure(outcome), m));
    }
  };

  return (
    <>
      {problem === null ? null : <Note tone="danger">{problem}</Note>}
      {canWrite && !deleted ? (
        <ActionRow
          icon={editing ? "doc.text" : "pencil"}
          title={
            editing
              ? m(msg({ context: "verb, stop editing and show the text" })`Read`)
              : m(msg("Edit"))
          }
          disabled={editor.text === undefined || busy}
          onPress={() => setEditing(!editing)}
        />
      ) : null}
      {canWrite && editor.save !== null && !deleted ? (
        <ActionRow
          icon="checkmark"
          title={m(msg("Save"))}
          disabled={busy}
          onPress={() => void save()}
        />
      ) : null}
      {canWrite && editor.hasDraft ? (
        <ActionRow
          icon="trash"
          title={m(msg("Discard draft"))}
          disabled={busy}
          onPress={() => {
            setEditing(false);
            setFailure(null);
            setDraft(null);
          }}
        />
      ) : canWrite && entry.hasPrevious ? (
        <ActionRow
          icon="arrow.uturn.backward"
          title={m(msg("Restore previous version"))}
          disabled={busy}
          onPress={() => void restore()}
        />
      ) : null}
      {editor.text === undefined || deleted ? null : editing ? (
        <FieldRow
          placeholder={entry.name}
          defaultValue={editor.text}
          multiline
          onChange={(contents) => setDraft(editor.edit(contents, busy))}
        />
      ) : (
        <Markdown text={editor.text} />
      )}
    </>
  );
}
