import { FileDiff } from "@pierre/diffs/react";
import type {
  EnvironmentId,
  ReviewDiffFileStat,
  ReviewDiffPreviewInput,
  VcsReleaseQueue,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { getRenderablePatch, useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { DIFF_VIEW_UNSAFE_CSS } from "../diffs/StyledDiffCodeView";
import { Spinner } from "../ui/spinner";

type Repository = { environmentId: EnvironmentId; cwd: string };
type Fix = VcsReleaseQueue["staged"][number];

const ROW_CLASS =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-start outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const sourceKind = (fix: Fix) => (fix.worktree ? "branch-range" : "commit");

function useStagedPreview(
  { environmentId, cwd }: Repository,
  fix: Fix,
  options: Pick<ReviewDiffPreviewInput, "file" | "metadataOnly">,
) {
  const m = useMessages();
  const preview = useEnvironmentQuery(
    reviewEnvironment.diffPreview({
      environmentId,
      input: fix.worktree
        ? { cwd: fix.worktree, sourceKind: "branch-range", ...options }
        : { cwd, commitSha: fix.revision, ...options },
    }),
    m,
  );
  return {
    ...preview,
    source: preview.data?.sources.find((source) => source.kind === sourceKind(fix)),
  };
}

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="ms-auto flex shrink-0 gap-1.5 text-xs tabular-nums">
      <span className="text-success">+{additions}</span>
      <span className="text-error">−{deletions}</span>
    </span>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
    />
  );
}

function FilePatch({
  repository,
  fix,
  file,
}: {
  repository: Repository;
  fix: Fix;
  file: ReviewDiffFileStat;
}) {
  const gt = useGT();
  const m = useMessages();
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const { source, error, isPending } = useStagedPreview(repository, fix, {
    file: {
      path: file.path,
      previousPath: file.previousPath,
      sourceKind: sourceKind(fix),
      ...(file.changeType ? { changeType: file.changeType } : {}),
    },
  });
  const patch = getRenderablePatch(source?.diff, "staged:" + fix.revision, undefined, m);
  if (patch?.kind === "files")
    return (
      <DiffWorkerPoolProvider>
        {patch.files.map((fileDiff) => (
          <FileDiff
            key={fileDiff.name}
            fileDiff={fileDiff}
            options={{
              diffStyle: "unified",
              overflow: "scroll",
              disableFileHeader: true,
              theme,
              themeType: appearance,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
            }}
          />
        ))}
      </DiffWorkerPoolProvider>
    );
  return (
    <pre className="overflow-x-auto p-2 text-xs text-muted-foreground">
      {isPending ? <Spinner size="xs" /> : (error ?? patch?.text ?? gt`No changes`)}
    </pre>
  );
}

function StagedFile({
  repository,
  fix,
  file,
}: {
  repository: Repository;
  fix: Fix;
  file: ReviewDiffFileStat;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        className={cn(ROW_CLASS, "min-h-7 py-1")}
        onClick={() => setOpen(!open)}
      >
        <Chevron open={open} />
        <span className="min-w-0 break-all text-start font-mono text-xs">{file.path}</span>
        <Counts additions={file.additions} deletions={file.deletions} />
      </button>
      {open ? (
        <div className="diff-render-surface my-1 max-h-[45vh] overflow-auto rounded-md border">
          <FilePatch repository={repository} fix={fix} file={file} />
        </div>
      ) : null}
    </li>
  );
}

export function StagedChange({
  repository,
  fix,
  prerequisites,
  leading,
  actions,
}: {
  repository: Repository;
  fix: Fix;
  prerequisites: readonly string[];
  leading: React.ReactNode;
  actions: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { source, error } = useStagedPreview(repository, fix, { metadataOnly: true });
  const files = source?.files;
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1.5 py-0.5">
        {leading}
        <button
          type="button"
          aria-expanded={open}
          className={cn(ROW_CLASS, "h-8 flex-1")}
          onClick={() => setOpen(!open)}
        >
          <Chevron open={open} />
          <span className="min-w-0 truncate font-medium" dir="auto">
            {fix.title}
          </span>
          {files ? (
            <Counts
              additions={files.reduce((sum, file) => sum + file.additions, 0)}
              deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
            />
          ) : null}
        </button>
        {actions}
      </div>
      {prerequisites.map((title) => (
        <div key={title} className="truncate ps-8 text-xs text-muted-foreground">
          ↳ {title}
        </div>
      ))}
      {open ? (
        <ul className="ps-6 pb-1">
          {files?.map((file) => (
            <StagedFile key={file.path} repository={repository} fix={fix} file={file} />
          ))}
          {files ? null : (
            <li className="px-1.5 py-1 text-xs text-muted-foreground">
              {error ?? <Spinner size="xs" />}
            </li>
          )}
        </ul>
      ) : null}
    </li>
  );
}
