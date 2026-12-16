import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  derivePendingThreadRequests,
  userInputDraftKey,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "../../questionAttachments";
import { useQuietThreadProjection, useThreadError, useThreadStatus } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { ThreadApproval } from "./ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { usePendingUserInputDraft } from "./usePendingThreadRequests";

function QuestionForm({
  threadRef,
  prompt,
  cwd,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  prompt: ThreadPendingUserInput;
  cwd: string | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const permitted = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const key = userInputDraftKey(threadRef.environmentId, threadRef.threadId, prompt.requestId);
  const {
    activePendingDraftAnswers: answers,
    activePendingProgress: progress,
    activePendingResolvedAnswers: resolved,
  } = usePendingUserInputDraft({
    environmentId: threadRef.environmentId,
    activeThreadId: threadRef.threadId,
    activePendingUserInput: prompt,
    supportsQuestionAttachments: false,
  });
  const setIndex = (index: number) => usePendingUserInputQuestionIndex.setState({ [key]: index });
  const setAnswer = (id: string, answer: PendingUserInputDraftAnswer) => {
    usePendingUserInputAnswers.setState((current) => ({
      [key]: { ...current[key], [id]: answer },
    }));
  };
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  if (!progress?.activeQuestion) return null;
  const { activeQuestion: question, questionIndex: index } = progress;
  const disabled = !permitted || sending || prompt.responseCapability === "not_resumable";
  const advance = async () => {
    if (disabled || inFlight.current || !progress.canAdvance) return;
    if (!progress.isLastQuestion) {
      setIndex(index + 1);
      return;
    }
    if (!resolved) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const result = await respond({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, requestId: prompt.requestId, answers: resolved },
    });
    if (result._tag === "Success") {
      onClose();
      return;
    }
    inFlight.current = false;
    setSending(false);
    if (!isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          messages(msg("Failed to submit user input.")),
      );
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="-mx-4 text-sm [--composer-banner-icon-column:0px]">
        <ComposerPendingUserInputPanel
          pendingUserInputs={[{ ...prompt, dismissible: false }]}
          threadRef={threadRef}
          cwd={cwd}
          disabled={disabled}
          respondingRequestIds={sending ? [prompt.requestId] : []}
          answers={answers}
          questionIndex={index}
          onToggleOption={(id, value) => {
            if (id !== question.id || disabled) return false;
            setAnswer(id, togglePendingUserInputOptionSelection(question, answers[id], value));
            return true;
          }}
          onAdvance={() => void advance()}
          onDismiss={onClose}
        />
      </div>
      {question.allowCustomAnswer !== false ? (
        <Textarea
          key={question.id}
          aria-label={gt`Type your answer`}
          placeholder={gt`Type your answer`}
          rows={2}
          value={progress.customAnswer}
          disabled={disabled}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setAnswer(
              question.id,
              setPendingUserInputCustomAnswer(question, answers[question.id], value),
            );
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void advance();
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {index > 0 ? (
          <Button variant="outline" disabled={sending} onClick={() => setIndex(index - 1)}>
            {gt({ context: "button that goes to the previous question" })`Previous`}
          </Button>
        ) : null}
        <Button
          disabled={disabled || !progress.canAdvance || (progress.isLastQuestion && !resolved)}
          onClick={() => void advance()}
        >
          {sending
            ? gt`Submitting...`
            : progress.isLastQuestion
              ? gt({ context: "verb, submits answers" })`Submit`
              : gt({ context: "button that goes to the next question" })`Next`}
        </Button>
      </div>
    </div>
  );
}

export function CurrentQuestionDialog(props: {
  threadRef: ScopedThreadRef;
  prompt: ThreadPendingUserInput;
  cwd: string | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-question-dialog className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{gt`Answer pending questions`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <QuestionForm {...props} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export default function ThreadRequestDialog({
  thread,
  onClose,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  onClose: () => void;
  onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const status = useThreadStatus(threadRef);
  const error = useThreadError(threadRef);
  const request = thread.source.pendingRuntimeRequest;
  if (!request) return null;
  const pending = projection && derivePendingThreadRequests(projection);
  const question = pending?.userInputs.find((entry) => entry.requestId === request.id);
  const approval = pending?.approvals.find((entry) => entry.requestId === request.id);
  const card = projection?.visibleTurnItems.findLast(
    (row) =>
      row.visibility === "local" &&
      String(row.item.id) === request.id &&
      (row.item.type === "secret_request" || row.item.type === "link_request"),
  )?.item;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup data-question-dialog className="max-w-xl">
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-2 pe-7">
            <DialogTitle className="min-w-0 flex-1">{thread.title}</DialogTitle>
            <Button size="sm" variant="ghost" onClick={() => onOpenThread(threadRef)}>
              {gt`Open thread`} <ArrowUpRightIcon />
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>
          {card?.type === "secret_request" && card.secretStatus === "pending" ? (
            <SecretRequestCard
              environmentId={thread.environmentId}
              visibility="local"
              item={card}
            />
          ) : card?.type === "link_request" && card.linkStatus === "pending" ? (
            <LinkRequestCard environmentId={thread.environmentId} visibility="local" item={card} />
          ) : approval ? (
            <ThreadApproval entry={{ thread: threadRef, title: thread.title, approval }} />
          ) : question ? (
            <QuestionForm
              threadRef={threadRef}
              prompt={question}
              cwd={thread.worktreePath ?? undefined}
              onClose={onClose}
            />
          ) : error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : status === "live" || status === "deleted" ? (
            <T>Resolved or dismissed</T>
          ) : (
            gt`Loading…`
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
