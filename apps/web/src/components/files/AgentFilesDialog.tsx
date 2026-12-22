import { useAtomValue } from "@effect/atom-react";
import {
  AgentFileDraft,
  agentFileEditor,
  draftAfterSave,
  agentFileErrorText,
  agentFileLabel,
  agentFileProblemText,
} from "@t3tools/client-runtime/state/agentFiles";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type AgentFileEntry,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { newMessageId } from "~/lib/utils";
import { agentFileEnvironment } from "~/state/agentFiles";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { useEditableAfterHighlight } from "./useEditableAfterHighlight";

const StoredDraft = Schema.NullOr(AgentFileDraft);
const createEditor: EditorFactory<undefined, undefined> = (type, options, key) =>
  new Editor(type, options, key);

function DraftSource({
  name,
  contents,
  onChange,
}: {
  readonly name: string;
  readonly contents: string;
  readonly onChange: (text: string) => void;
}) {
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const [file] = useState(() => ({ name, contents, cacheKey: newMessageId() }));
  const { ready, onPostRender } = useEditableAfterHighlight(file);
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer className="file-preview-virtualizer min-h-0 flex-1 overflow-auto">
        <File
          file={file}
          edit={ready}
          onEditChange={(event) => onChange(event.file.contents)}
          options={{
            disableFileHeader: true,
            overflow: "wrap",
            theme,
            themeType: resolvedTheme,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
        />
      </Virtualizer>
    </EditProvider>
  );
}

function AgentFileView({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: AgentFileEntry;
}) {
  const gt = useGT();
  const m = useMessages();
  const { id } = entry;
  const file = useEnvironmentQuery(agentFileEnvironment.read({ environmentId, input: { id } }), m);
  const [draft, setDraft] = useLocalStorage(
    `l4code:agent-file:${JSON.stringify([environmentId, id])}`,
    null,
    StoredDraft,
  );
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const canWrite = useAtomValue(agentFileEnvironment.write.permissionAtom(environmentId));
  const write = useAtomCommand(agentFileEnvironment.write, { reportFailure: false });
  const restore = useAtomCommand(agentFileEnvironment.restore, { reportFailure: false });
  const editor = agentFileEditor(draft, file.data);
  const deleted = entry.kind === "skill" && !entry.exists;
  const problem =
    failure ??
    (entry.problem === null ? null : agentFileProblemText(entry.problem, m)) ??
    (file.failure === null ? file.error : agentFileErrorText(file.failure, m)) ??
    (editor.changedElsewhere
      ? gt`This file changed while you were editing. Saving replaces the newer version.`
      : null);

  const run = async (action: () => ReturnType<typeof write> | ReturnType<typeof restore>) => {
    setBusy(true);
    setFailure(null);
    const result = await action();
    setBusy(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      setFailure(agentFileErrorText(squashAtomCommandFailure(result), m));
    }
    return false;
  };
  const save = async () => {
    const change = editor.save;
    if (change === null) return;
    await run(async () => {
      const result = await write({ environmentId, input: { id, ...change } });
      if (result._tag !== "Success" || result.value.status !== "saved") return result;
      const keepDraft = draftAfterSave(change.contents, result.value.revision);
      setDraft((latest) => {
        const next = keepDraft(latest);
        if (next === null) setEditing(false);
        return next;
      });
      return result;
    });
  };

  return (
    <>
      {canWrite ? (
        <div className="flex flex-wrap items-center gap-1">
          {deleted ? null : (
            <Button
              variant="ghost"
              size="sm"
              disabled={editor.text === undefined || busy}
              onClick={() => setEditing(!editing)}
            >
              {editing ? gt`Read` : gt`Edit`}
            </Button>
          )}
          {editor.hasDraft ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setFailure(null);
                setDraft(null);
              }}
            >
              <T>Discard draft</T>
            </Button>
          ) : entry.hasPrevious ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                void run(() => restore({ environmentId, input: { id } }));
              }}
            >
              <T>Restore previous version</T>
            </Button>
          ) : null}
          {deleted ? null : (
            <Button
              className="ms-auto"
              size="sm"
              disabled={editor.save === null || busy}
              onClick={() => void save()}
            >
              <T>Save</T>
            </Button>
          )}
        </div>
      ) : null}
      {problem === null ? null : (
        <div role="alert" className="text-sm text-destructive-foreground">
          {problem}
        </div>
      )}
      {editor.text === undefined || deleted ? null : editing ? (
        <DiffWorkerPoolProvider>
          <DraftSource
            name="AGENTS.md"
            contents={editor.text}
            onChange={(contents) => setDraft(editor.edit(contents, busy))}
          />
        </DiffWorkerPoolProvider>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto py-3">
          <ChatMarkdown
            text={editor.text}
            cwd={undefined}
            environmentId={environmentId}
            parseRawHtml={false}
          />
        </div>
      )}
    </>
  );
}

function AgentFilePicker({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const files = useEnvironmentQuery(agentFileEnvironment.list({ environmentId, input: {} }), m);
  const [selected, select] = useState<string | null>(null);
  const entries = files.data?.entries ?? [];
  const entry = entries.find(({ id }) => id === selected) ?? entries[0];
  const label = (item: AgentFileEntry) =>
    item.kind === "skill" && !item.exists
      ? gt`${{ name: agentFileLabel(item) }} (deleted)`
      : agentFileLabel(item);
  const items = (kind: AgentFileEntry["kind"]) =>
    entries
      .filter((item) => item.kind === kind)
      .map((item) => (
        <SelectItem key={item.id} value={item.id}>
          {label(item)}
        </SelectItem>
      ));
  const skills = items("skill");
  return (
    <>
      {files.error === null ? null : (
        <div role="alert" className="text-sm text-destructive-foreground">
          {files.error}
        </div>
      )}
      {entry === undefined ? null : (
        <>
          <Select value={entry.id} onValueChange={select}>
            <SelectTrigger aria-label={gt`File`}>
              <SelectValue>{label(entry)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {items("instructions")}
              {skills.length === 0 ? null : (
                <SelectGroup>
                  <SelectGroupLabel>{gt`Skills`}</SelectGroupLabel>
                  {skills}
                </SelectGroup>
              )}
            </SelectPopup>
          </Select>
          <AgentFileView key={entry.id} environmentId={environmentId} entry={entry} />
        </>
      )}
    </>
  );
}

export default function AgentFilesDialog({
  environmentId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const readable = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  const machines = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.linkAgentFiles === true &&
      readable.has(environment.environmentId),
  );
  const [selected, select] = useState<EnvironmentId | null>(environmentId);
  const machine = machines.find((item) => item.environmentId === selected) ?? machines[0];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="h-[min(90dvh,72rem)] max-w-5xl">
        <DialogHeader>
          <DialogTitle>{gt`Instructions and skills`}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {machine === undefined ? null : (
              <>
                {machines.length > 1 ? (
                  <Select value={machine.environmentId} onValueChange={select}>
                    <SelectTrigger aria-label={gt`Machine`}>
                      <SelectValue>{machine.label}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {machines.map((item) => (
                        <SelectItem key={item.environmentId} value={item.environmentId}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
                <AgentFilePicker
                  key={machine.environmentId}
                  environmentId={machine.environmentId}
                />
              </>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
