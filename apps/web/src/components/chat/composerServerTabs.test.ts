import type { DiscoveredLocalServer, PreviewSessionSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";
import { composerServerTabs } from "./composerServerTabs";

const server = (port: number): DiscoveredLocalServer => ({
  host: "127.0.0.1",
  port,
  url: `http://localhost:${port}/`,
  processName: "node",
  pid: port,
  terminal: null,
  agent: null,
});

const session = (tabId: string, url: string | null) =>
  ({
    threadId: "thread",
    tabId,
    navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
    canGoBack: false,
    canGoForward: false,
  }) as unknown as PreviewSessionSnapshot;

const browser = (tabId: string): RightPanelSurface => ({
  id: `browser:${tabId}`,
  kind: "preview",
  resourceId: tabId,
});

const base = {
  servers: [server(5173)],
  surfaces: [] as RightPanelSurface[],
  sessions: {} as Record<string, PreviewSessionSnapshot>,
  shownSurfaceId: null,
  surfacesListed: false,
  resolveUrl: (url: string) => url,
};

describe("composerServerTabs", () => {
  it("offers a server the thread started before any browser shows it", () => {
    expect(composerServerTabs(base)).toEqual([{ server: server(5173), surface: null }]);
  });

  it("reuses the browser tab already on the server, at any path", () => {
    const tab = browser("a");
    expect(
      composerServerTabs({
        ...base,
        surfaces: [tab],
        sessions: { a: session("a", "http://127.0.0.1:5173/inbox?x=1") },
      }),
    ).toEqual([{ server: server(5173), surface: tab }]);
  });

  it("hides the server while its browser tab is the one on screen", () => {
    expect(
      composerServerTabs({
        ...base,
        surfaces: [browser("a")],
        sessions: { a: session("a", "http://localhost:5173/") },
        shownSurfaceId: "browser:a",
      }),
    ).toEqual([]);
  });

  it("hides the server when the composer already lists its browser tab", () => {
    expect(
      composerServerTabs({
        ...base,
        surfaces: [browser("a")],
        sessions: { a: session("a", "http://localhost:5173/") },
        surfacesListed: true,
      }),
    ).toEqual([]);
  });

  it("matches the address the browser was sent to for a remote machine", () => {
    const tab = browser("a");
    expect(
      composerServerTabs({
        ...base,
        surfaces: [tab],
        sessions: { a: session("a", "http://devbox.lan:5173/") },
        resolveUrl: (url) => url.replace("localhost", "devbox.lan"),
      }),
    ).toEqual([{ server: server(5173), surface: tab }]);
  });

  it("matches an https page on the server's port", () => {
    const tab = browser("a");
    expect(
      composerServerTabs({
        ...base,
        surfaces: [tab],
        sessions: { a: session("a", "https://localhost:5173/") },
      }),
    ).toEqual([{ server: server(5173), surface: tab }]);
  });

  it("hides the server while any of its tabs is on screen", () => {
    expect(
      composerServerTabs({
        ...base,
        surfaces: [browser("a"), browser("b")],
        sessions: {
          a: session("a", "http://localhost:5173/"),
          b: session("b", "http://localhost:5173/docs"),
        },
        shownSurfaceId: "browser:b",
      }),
    ).toEqual([]);
  });

  it("does not take a tab that left the server for it", () => {
    expect(
      composerServerTabs({
        ...base,
        surfaces: [browser("a"), browser("b")],
        sessions: {
          a: session("a", "http://localhost:3000/"),
          b: session("b", "https://example.com:5174/"),
        },
      }),
    ).toEqual([{ server: server(5173), surface: null }]);
  });
});
