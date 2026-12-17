import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, type ScopedThreadRef } from "@t3tools/contracts";
import { isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { Atom } from "effect/reactivity";
import { FileIcon } from "lucide-react";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentsWithScope } from "~/state/session";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import type { PaletteDetail } from "./CommandPaletteAsk";
import {
  paletteFileTargets,
  type PaletteCheckout,
  type PaletteFileTarget,
} from "./CommandPaletteAsk.logic";

const fileResults = Atom.family((key: string) => {
  const { query, targets } = JSON.parse(key) as { query: string; targets: PaletteFileTarget[] };
  return Atom.make((get) => {
    const matches: { target: PaletteFileTarget; path: string; exact: boolean }[] = [];
    let pending = 0;
    let failed = false;
    for (const target of targets) {
      if (pending >= 3) break;
      const term = isAbsolutePath(query)
        ? workspaceRelativeFilePath(query, target.cwd)
        : query.replace(/^\.[/\\]/, "");
      if (!term || term === ".") continue;
      const result = get(
        projectEnvironment.searchEntries({
          environmentId: target.environmentId,
          input: { cwd: target.cwd, query: term, kind: "file", limit: 6 },
        }),
      );
      if (result.waiting || result._tag === "Initial") pending++;
      if (result._tag === "Failure") failed = true;
      if (result._tag !== "Success") continue;
      for (const entry of result.value.entries) {
        if (entry.kind === "file")
          matches.push({ target, path: entry.path, exact: entry.path === term });
      }
    }
    return { matches, pending, failed };
  }).pipe(Atom.withLabel("palette-file-results"));
});

export function usePaletteFiles(
  search: string,
  active: PaletteCheckout | null,
  activeRef: ScopedThreadRef | null,
  show: (detail: PaletteDetail) => void,
) {
  const { environments } = useEnvironments();
  const projects = useProjects();
  const connected = environments.filter((entry) => entry.connection.phase === "connected");
  const readable = useEnvironmentsWithScope(connected, AuthFilesystemReadScope);
  const query = search.trim();
  const debounced = useDebouncedValue(query, 200);
  const enabled = query.length >= 2 && query.length <= 256 && query === debounced;
  const targets = enabled
    ? paletteFileTargets(
        projects,
        active,
        readable,
        new Map(
          connected.map((entry) => [entry.environmentId, entry.serverConfig?.scratchWorkspaceRoot]),
        ),
      )
    : [];
  const result = useAtomValue(
    fileResults(JSON.stringify({ query: enabled ? query : "", targets })),
  );
  const terms = query.toLowerCase().split(/\s+/);
  const matches =
    terms.length > 1
      ? result.matches.filter(({ path }) =>
          terms.every((term) => path.toLowerCase().includes(term)),
        )
      : result.matches;
  const items: CommandPaletteActionItem[] = enabled
    ? matches.map(({ target, path }) => {
        const machine = connected.find((entry) => entry.environmentId === target.environmentId);
        const inCurrent = target.current && activeRef?.environmentId === target.environmentId;
        return {
          kind: "action",
          value: JSON.stringify(["file", target.environmentId, target.projectId, target.cwd, path]),
          searchTerms: [path],
          title: path,
          descriptionBelow: true,
          description: `${machine?.label ?? target.environmentId} · ${target.title} · ${target.cwd}`,
          icon: <FileIcon className={ITEM_ICON_CLASS} />,
          keepOpen: !inCurrent,
          run: async () => {
            if (inCurrent) {
              useRightPanelStore.getState().openFile(activeRef, path);
            } else {
              show({ kind: "file", target, path, query: search });
            }
          },
        };
      })
    : [];
  const exact = enabled ? matches.findIndex((entry) => entry.exact) : -1;
  return {
    items,
    exact: items[exact],
    failed: enabled && result.failed,
    pending: enabled && result.pending > 0,
  };
}
