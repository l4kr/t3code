import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type PreviewSessionSnapshot,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { GlobeIcon } from "lucide-react";

import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { useTheme } from "~/hooks/useTheme";
import { useThreadDiscoveredPorts } from "~/portDiscoveryState";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { ScrollArea } from "../ui/scroll-area";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { previewFaviconOf, SurfaceIcon, surfaceTitle } from "../RightPanelTabs";
import { ComposerBanner } from "./ComposerBanner";
import { composerServerTabs, type ComposerServerTab } from "./composerServerTabs";

const LISTED_ELSEWHERE: ReadonlySet<RightPanelSurface["kind"]> = new Set([
  "thread",
  "linked-thread",
  "subagents",
  "device",
]);

export function composerPanelTabSurfaces(surfaces: readonly RightPanelSurface[]) {
  return surfaces.filter((surface) => !LISTED_ELSEWHERE.has(surface.kind));
}

const TAB_CHIP_CLASS =
  "flex h-7 min-w-18 max-w-44 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-muted-foreground transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:text-foreground";

interface ComposerPanelTabsProps {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  surfaces: readonly RightPanelSurface[];
  /** Whether to list the panel's own tabs, for layouts where the panel hides them. */
  listSurfaces: boolean;
  activeSurfaceId: string | null;
  /** The panel surface on screen right now, if any. */
  shownSurfaceId: string | null;
  /** Whether to offer the local servers the thread started. */
  offerServers: boolean;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  terminalLabelsById: ReadonlyMap<string, string>;
  hidden?: boolean;
  onOpen: (surface: RightPanelSurface) => void;
}

export function ComposerPanelTabs(props: ComposerPanelTabsProps) {
  const gt = useGT();
  const messages = useMessages();
  const canOpenServers =
    useEnvironmentScope(props.environmentId, AuthPreviewOperateScope) && props.offerServers;
  const servers = useThreadDiscoveredPorts({
    environmentId: canOpenServers ? props.environmentId : null,
    threadId: props.threadId,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const serverTabs = composerServerTabs({
    servers,
    surfaces: props.surfaces,
    sessions: props.previewSessions,
    shownSurfaceId: props.shownSurfaceId,
    surfacesListed: props.listSurfaces,
    resolveUrl: (url) =>
      previewRuntimeFor(props.environmentId) === "server"
        ? url
        : resolveDiscoveredServerUrl(props.environmentId, url),
  });
  const listedSurfaces = props.listSurfaces ? props.surfaces : [];
  if (listedSurfaces.length === 0 && serverTabs.length === 0) return null;

  const openServer = async (tab: ComposerServerTab) => {
    if (tab.surface !== null) {
      props.onOpen(tab.surface);
      return;
    }
    const result = await openDiscoveredPort({
      threadRef: scopeThreadRef(props.environmentId, props.threadId),
      port: tab.server,
      openPreview,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to open preview`,
          description: thrownErrorMessage(error, messages) ?? String(error),
        }),
      );
    }
  };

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
          {listedSurfaces.map((surface) => (
            <PanelTabChip key={surface.id} {...props} surface={surface} />
          ))}
          {serverTabs.map((tab) => (
            <button
              key={tab.server.port}
              type="button"
              data-composer-server-tab={tab.server.port}
              aria-label={gt`Open localhost:${{ port: tab.server.port }} in the browser panel`}
              className={TAB_CHIP_CLASS}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void openServer(tab)}
            >
              <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">localhost:{tab.server.port}</span>
            </button>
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
      className={TAB_CHIP_CLASS}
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
