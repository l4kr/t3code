import type { DiscoveredLocalServer, PreviewSessionSnapshot } from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { isWildcardHost } from "@t3tools/shared/hostClassification";

import type { RightPanelSurface } from "~/rightPanelStore";

export interface ComposerServerTab {
  readonly server: DiscoveredLocalServer;
  readonly surface: RightPanelSurface | null;
}

const portOf = (url: URL) => url.port || (url.protocol === "https:" ? "443" : "80");

const parse = (url: string) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

const showsServer = (pageUrl: string, serverUrl: string, resolvedUrl: string) => {
  const page = parse(pageUrl);
  if (page === null) return false;
  return [serverUrl, resolvedUrl].some((candidate) => {
    const target = parse(candidate);
    if (target === null || portOf(page) !== portOf(target)) return false;
    const local = (host: string) => isLoopbackHost(host) || isWildcardHost(host);
    return page.hostname === target.hostname || (local(page.hostname) && local(target.hostname));
  });
};

export function composerServerTabs(input: {
  readonly servers: ReadonlyArray<DiscoveredLocalServer>;
  readonly surfaces: readonly RightPanelSurface[];
  readonly sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  readonly shownSurfaceId: string | null;
  readonly surfacesListed: boolean;
  readonly resolveUrl: (url: string) => string;
}): ComposerServerTab[] {
  const tabs: ComposerServerTab[] = [];
  for (const server of input.servers) {
    const resolvedUrl = input.resolveUrl(server.url);
    const matches = input.surfaces.filter((candidate) => {
      if (candidate.kind !== "preview" || candidate.resourceId === null) return false;
      const status = input.sessions[candidate.resourceId]?.navStatus;
      return (
        status !== undefined &&
        status._tag !== "Idle" &&
        showsServer(status.url, server.url, resolvedUrl)
      );
    });
    const surface =
      matches.find((candidate) => candidate.id === input.shownSurfaceId) ?? matches[0] ?? null;
    if (surface !== null && (input.surfacesListed || surface.id === input.shownSurfaceId)) continue;
    tabs.push({ server, surface });
  }
  return tabs;
}
