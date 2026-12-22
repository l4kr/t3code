import { lazy, Suspense, useState } from "react";
import { BookOpenTextIcon } from "lucide-react";
import {
  AuthFilesystemReadScope,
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
import {
  ChevronDownIcon,
  GitBranchIcon,
  FolderIcon,
  GlobeIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
} from "lucide-react";

import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { useTheme } from "~/hooks/useTheme";
import { useThreadDiscoveredPorts } from "~/portDiscoveryState";
import { useThreadPreviewState, type DesktopPreviewOverlay } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { Button } from "../ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { previewFaviconOf, SurfaceIcon, surfaceTitle } from "../RightPanelTabs";
import { ComposerBanner } from "./ComposerBanner";
import { composerServerTabs, type ComposerServerTab } from "./composerServerTabs";

const AgentFilesDialog = lazy(() => import("../files/AgentFilesDialog"));

const LISTED_ELSEWHERE: ReadonlySet<RightPanelSurface["kind"]> = new Set([
  "thread",
  "linked-thread",
  "subagents",
  "files",
  "diff",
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
  terminalLabelsById: ReadonlyMap<string, string>;
  hidden?: boolean;
  onFiles: (() => void) | null;
  onDiff: (() => void) | null;
  onTerminal: (() => void) | null;
  onBrowser: (() => void) | null;
  onDevice: () => void;
  onOpen: (surface: RightPanelSurface) => void;
}

export function ComposerPanelTabs(props: ComposerPanelTabsProps) {
  const gt = useGT();
  const messages = useMessages();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const previewState = useThreadPreviewState(threadRef);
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
    sessions: previewState.sessions,
    shownSurfaceId: props.shownSurfaceId,
    surfacesListed: props.listSurfaces,
    resolveUrl: (url) =>
      previewRuntimeFor(props.environmentId) === "server"
        ? url
        : resolveDiscoveredServerUrl(props.environmentId, url),
  });
  const listedSurfaces = props.listSurfaces ? props.surfaces : [];
  const terminal =
    listedSurfaces.find(
      (surface) => surface.kind === "terminal" && surface.id === props.activeSurfaceId,
    ) ?? listedSurfaces.findLast((surface) => surface.kind === "terminal");
  const canReadFiles = useEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const hasAgentFiles =
    useEnvironment(props.environmentId)?.serverConfig?.environment.capabilities.linkAgentFiles ===
      true && canReadFiles;
  const [agentFiles, showAgentFiles] = useState(false);
  const tools = [
    { icon: FolderIcon, title: gt`Files`, open: props.onFiles },
    { icon: GitBranchIcon, title: gt`Git`, open: props.onDiff },
    {
      icon: SquareTerminalIcon,
      title: gt`Terminal`,
      open: terminal ? () => props.onOpen(terminal) : props.onTerminal,
    },
    { icon: GlobeIcon, title: gt`Browser`, open: props.onBrowser },
    {
      icon: SmartphoneIcon,
      title: gt({ context: "a simulator or emulator" })`Device`,
      open: props.onDevice,
    },
    ...(hasAgentFiles
      ? [
          {
            icon: BookOpenTextIcon,
            title: gt`Instructions and skills`,
            open: () => showAgentFiles(true),
          },
        ]
      : []),
  ];
  const hasTabs = listedSurfaces.length + serverTabs.length > 0;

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
      {agentFiles ? (
        <Suspense fallback={null}>
          <AgentFilesDialog
            environmentId={props.environmentId}
            onClose={() => showAgentFiles(false)}
          />
        </Suspense>
      ) : null}
      <div className="flex min-w-0 items-center">
        <ScrollArea radius="none" hideScrollbars scrollFade className="min-w-0">
          <div className="flex w-max items-center">
            <div
              role="group"
              aria-label={gt`Workspace tools`}
              className="flex shrink-0 items-center"
            >
              {tools.map(
                ({ icon: Icon, title, open }) =>
                  open && (
                    <Button
                      key={title}
                      type="button"
                      size="sm"
                      variant="ghost"
                      title={title}
                      aria-label={title}
                      onClick={open}
                    >
                      <Icon aria-hidden className="size-3.5" />
                      <span
                        className={cn(
                          "hidden",
                          hasTabs ? "min-[2100px]:inline" : "min-[1250px]:inline",
                        )}
                      >
                        {title}
                      </span>
                    </Button>
                  ),
              )}
            </div>
            {hasTabs ? <div aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" /> : null}
            <div
              role="group"
              aria-label={gt`Panel tabs`}
              className="flex w-max items-center gap-0.5"
            >
              {listedSurfaces.map((surface) => (
                <PanelTabChip
                  key={surface.id}
                  {...props}
                  previewSessions={previewState.sessions}
                  desktopByTabId={previewState.desktopByTabId}
                  surface={surface}
                />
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
          </div>
        </ScrollArea>
        <Menu>
          <MenuTrigger
            render={
              <Button type="button" size="icon-sm" variant="ghost" aria-label={gt`Panel tabs`} />
            }
          >
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            {tools.map(
              ({ icon: Icon, title, open }) =>
                open && (
                  <MenuItem key={title} onClick={open}>
                    <Icon aria-hidden />
                    {title}
                  </MenuItem>
                ),
            )}
            {listedSurfaces.map((surface) => (
              <MenuItem key={surface.id} onClick={() => props.onOpen(surface)}>
                <span className="truncate">
                  {surfaceTitle(surface, previewState.sessions, props.terminalLabelsById, messages)}
                </span>
              </MenuItem>
            ))}
            {serverTabs.map((tab) => (
              <MenuItem key={tab.server.port} onClick={() => void openServer(tab)}>
                localhost:{tab.server.port}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
    </ComposerBanner.Root>
  );
}

function PanelTabChip(
  props: ComposerPanelTabsProps & {
    surface: RightPanelSurface;
    previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
    desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  },
) {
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
