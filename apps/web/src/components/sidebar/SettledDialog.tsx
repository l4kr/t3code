import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { searchThreadList } from "@t3tools/client-runtime/state/thread-list";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { useThreadSearch } from "../../state/queries";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";

export function SettledDialog({
  query,
  setQuery,
  environmentIds,
  scope,
  threads,
  projectTitleOf,
  environmentLabelOf,
  open,
  row,
  children,
}: {
  query: string;
  setQuery: (query: string | null) => void;
  environmentIds: readonly EnvironmentId[];
  scope: Parameters<typeof useThreadSearch>[2];
  threads: readonly EnvironmentThreadShell[];
  projectTitleOf: (thread: EnvironmentThreadShell) => string | null;
  environmentLabelOf: ((thread: EnvironmentThreadShell) => string | null) | undefined;
  open: (thread: EnvironmentThreadShell) => void;
  row: (thread: EnvironmentThreadShell) => ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const title = gt({ context: "sidebar section" })`Settled`;
  const search = useThreadSearch(environmentIds, query, scope);
  const searching = query.trim().length > 0;
  const { titleMatches, contentMatches } = searchThreadList(
    threads,
    query,
    new Set(search.matches.map(threadSearchMatchKey)),
    undefined,
    {
      projectTitleOf,
      ...(environmentLabelOf ? { environmentLabelOf } : {}),
      titleLimit: 50,
    },
  );
  const results = [...titleMatches, ...contentMatches];
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : setQuery(null))}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Input
            autoFocus
            type="search"
            value={query}
            aria-label={gt`Search threads`}
            placeholder={gt({ context: "search field placeholder" })`Search`}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              const first = results[0];
              if (event.key !== "Enter" || event.nativeEvent.isComposing || !first) return;
              event.preventDefault();
              open(first);
            }}
          />
          <div ref={attachSidebarTree} className="mt-3 h-[min(50vh,28rem)] overflow-y-auto">
            {searching && results.length === 0 ? (
              <p role="status" className="py-6 text-center text-xs text-muted-foreground">
                {search.isPending
                  ? gt`Searching thread messages…`
                  : search.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            ) : (
              <ul aria-label={title} className="flex flex-col gap-px">
                {searching ? results.map(row) : children}
              </ul>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
