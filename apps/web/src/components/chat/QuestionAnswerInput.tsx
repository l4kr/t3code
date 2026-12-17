import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { FileIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
  type ComposerImageAttachment,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { useTheme } from "../../hooks/useTheme";
import {
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import {
  attachmentUploadBlockReason,
  attachmentUploadFailureText,
} from "../../lib/attachmentUploadState";
import type { PendingUserInputProgress } from "../../pendingUserInput";
import { countQuestionAttachments, questionAttachmentDraftId } from "../../questionAttachments";
import { useServerConfigs } from "../../state/entities";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerAttachmentFileList,
  ComposerFilePreviewDialog,
} from "./ComposerAttachmentStrip";
import { ComposerImageThumbnail } from "./ComposerImageThumbnail";
import { environmentFileAttachmentBytes } from "./composerAttachmentFiles";
import { usePreparingComposerImages } from "./preparingComposerImages";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";

export function QuestionAnswerInput({
  threadRef,
  prompt,
  questionId,
  progress,
  disabled,
  onChange,
  onAdvance,
  onError,
}: {
  threadRef: ScopedThreadRef;
  prompt: ThreadPendingUserInput;
  questionId: string;
  progress: PendingUserInputProgress;
  disabled: boolean;
  onChange: (value: string) => void;
  onAdvance: () => void;
  onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const { environmentId, threadId } = threadRef;
  const config = useServerConfigs().get(environmentId) ?? null;
  const limit = environmentFileAttachmentBytes(
    config,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const target = questionAttachmentDraftId(environmentId, threadId, prompt.requestId, questionId);
  const { images, files } = useComposerThreadDraft(target);
  const preparing = usePreparingComposerImages(target);
  const uploads = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = files.find((file) => file.id === previewId);
  const picker = useRef<HTMLInputElement>(null);
  const canAttach = !disabled && config !== null;
  const upload = (ids: readonly string[]) => {
    const draft = useComposerDraftStore.getState().getComposerDraft(target);
    if (!draft) return;
    for (const image of [...draft.images, ...draft.files]) {
      if (ids.includes(image.id))
        startAttachmentUpload({ environmentId, image, draftTarget: target });
    }
  };
  const addImages = (next: ComposerImageAttachment[]) => {
    const ids = useComposerDraftStore.getState().addImages(target, next);
    upload(ids);
    return ids;
  };
  const remove = (id: string) => {
    if (disabled) return;
    const attachment = [...images, ...files].find((item) => item.id === id);
    if (!attachment) return;
    releaseDraftAttachment(attachment);
    const store = useComposerDraftStore.getState();
    if (attachment.type === "image") store.removeImage(target, id);
    else store.removeFile(target, id);
    onError(null);
  };
  const { stageComposerAttachments } = useComposerAttachmentIntake({
    activeThreadId: threadId,
    activePendingProgress: progress,
    activePendingIsResponding: disabled,
    pendingUserInputs: [prompt],
    supportsQuestionAttachments: canAttach,
    isLiteralPendingAnswer: progress.activeQuestion?.initialAnswer !== undefined,
    projectSelectionRequired: false,
    questionAttachmentTarget: target,
    attachmentTargetKey: target,
    attachmentDraftTarget: target,
    fileStagingLimit: limit,
    promptRef: { current: progress.customAnswer },
    composerImagesRef: { current: images },
    composerFilesRef: { current: files },
    composerEditorRef: { current: null },
    isRevertingCheckpointRef: { current: false },
    setThreadError: (_, message) => onError(message),
    countReservedAttachments: () =>
      countQuestionAttachments(
        prompt.questions.map((entry) =>
          questionAttachmentDraftId(environmentId, threadId, prompt.requestId, entry.id),
        ),
      ),
    addComposerImage: (image) => addImages([image]),
    addComposerImagesToDraft: addImages,
    addComposerFilesToDraft: (incoming) => {
      const result = useComposerDraftStore
        .getState()
        .addFiles(target, incoming, { appendReference: false });
      upload(result.committedIds);
      return result;
    },
    removeComposerImageFromDraft: remove,
    insertAttachmentReferences: () => false,
  });
  const attach = (picked: File[]) => {
    if (canAttach && picked.length > 0) void stageComposerAttachments(picked);
  };
  const pending = attachmentUploadBlockReason(
    {
      imageIds: [...images, ...files].map((item) => item.id),
      uploadsByImageId: uploads,
      environmentId,
    },
    messages,
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {files.length ? (
        <ComposerAttachmentFileList
          files={files}
          resolvedTheme={resolvedTheme}
          supportsAttachmentUploads={config !== null}
          maxFileAttachmentBytes={limit}
          fileStagingLimit={limit}
          environmentId={environmentId}
          attachmentDraftTarget={target}
          canOperateThread={canAttach}
          onPreviewFile={setPreviewId}
          onRemoveFile={remove}
        />
      ) : null}
      {preview ? (
        <ComposerFilePreviewDialog
          file={preview}
          onRemove={remove}
          onPreviewFileIdChange={setPreviewId}
        />
      ) : null}
      {images.map((image) => {
        const uploadState = uploads[image.id];
        return (
          <div className="flex min-w-0 items-center gap-2 text-sm" key={image.id}>
            <span className="size-10 shrink-0 overflow-hidden rounded-md">
              <ComposerImageThumbnail
                file={image.file}
                alt={image.name}
                className="size-full object-cover"
                fallback={<FileIcon />}
              />
            </span>
            <span className="flex-1 truncate">{image.name}</span>
            {uploadState?.status === "failed" ? (
              <>
                <span role="alert" className="text-xs text-destructive">
                  {attachmentUploadFailureText(uploadState, messages)}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={!canAttach}
                  aria-label={gt`Retry upload for ${{ name: image.name }}`}
                  onClick={() =>
                    retryAttachmentUpload({ environmentId, image, draftTarget: target })
                  }
                >
                  <RefreshCwIcon />
                </Button>
              </>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => remove(image.id)}
              aria-label={gt`Remove ${{ name: image.name }}`}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
      {pending || preparing.length > 0 ? (
        <span role="status" className="text-xs text-secondary-label">
          {pending ??
            gt({ context: "attachment status while an image is being processed" })`Preparing`}
        </span>
      ) : null}
      <div className="flex items-center gap-1">
        <Textarea
          aria-label={gt`Type your answer`}
          placeholder={gt`Type your answer`}
          rows={2}
          value={progress.customAnswer}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
          onPaste={(event) => {
            if (!canAttach || !event.clipboardData.files.length) return;
            event.preventDefault();
            attach(Array.from(event.clipboardData.files));
          }}
          onDragOver={(event) => {
            if (canAttach && event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            attach(Array.from(event.dataTransfer.files));
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onAdvance();
          }}
        />
        {canAttach ? (
          <>
            <ComposerAttachInput ref={picker} onPickFiles={attach} />
            <ComposerAttachButton onOpenPicker={() => picker.current?.click()} />
          </>
        ) : null}
      </div>
    </div>
  );
}
