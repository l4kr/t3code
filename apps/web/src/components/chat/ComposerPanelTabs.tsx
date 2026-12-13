import type { EnvironmentId, PreviewSessionSnapshot } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { useTheme } from "~/hooks/useTheme";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import { ScrollArea } from "../ui/scroll-area";
import { previewFaviconOf, SurfaceIcon, surfaceTitle } from "../RightPanelTabs";
import { ComposerBanner } from "./ComposerBanner";

const LISTED_ELSEWHERE: ReadonlySet<RightPanelSurface["kind"]> = new Set([
  "thread",
  "linked-thread",
  "subagents",
  "device",
]);

export function composerPanelTabSurfaces(surfaces: readonly RightPanelSurface[]) {
  return surfaces.filter((surface) => !LISTED_ELSEWHERE.has(surface.kind));
}

interface ComposerPanelTabsProps {
  surfaces: readonly RightPanelSurface[];
  activeSurfaceId: string | null;
  environmentId: EnvironmentId;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  terminalLabelsById: ReadonlyMap<string, string>;
  hidden?: boolean;
  onOpen: (surface: RightPanelSurface) => void;
}

export function ComposerPanelTabs(props: ComposerPanelTabsProps) {
  const gt = useGT();
  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      data-composer-shoulder-tab
      data-composer-panel-tabs
      inert={props.hidden}
      className={cn("min-w-0 flex-initial", props.hidden && "invisible")}
    >
      <ScrollArea radius="none" hideScrollbars scrollFade className="min-w-0">
        <div role="group" aria-label={gt`Panel tabs`} className="flex w-max items-center gap-0.5">
          {props.surfaces.map((surface) => (
            <PanelTabChip key={surface.id} {...props} surface={surface} />
          ))}
        </div>
      </ScrollArea>
    </ComposerBanner.Root>
  );
}

function PanelTabChip(props: ComposerPanelTabsProps & { surface: RightPanelSurface }) {
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const { surface } = props;
  const favicon = previewFaviconOf(surface, props.previewSessions, props.desktopByTabId);
  const title = surfaceTitle(surface, props.previewSessions, props.terminalLabelsById, messages);
  return (
    <button
      type="button"
      data-active={surface.id === props.activeSurfaceId ? "" : undefined}
      className="flex h-7 min-w-18 max-w-44 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-muted-foreground transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:text-foreground"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => props.onOpen(surface)}
    >
      <span className="relative flex shrink-0 items-center">
        <SurfaceIcon
          surface={surface}
          previewUrl={favicon.url}
          previewCapturedUrl={favicon.capturedUrl}
          theme={resolvedTheme}
          environmentId={props.environmentId}
          pullRequestStatusSeed={undefined}
        />
      </span>
      <span className="min-w-0 truncate">{title}</span>
    </button>
  );
}
