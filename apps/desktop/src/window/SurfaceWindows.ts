import * as Electron from "electron";

const SURFACE_PATH = "/surface";
const CASCADE_STEP = 36;
const SCAN_STEP = 4;
const LARGEST_SHARE = 0.9;
const surfaceContentsIds = new Set<number>();

type SurfaceWindow = Pick<
  Electron.BrowserWindow,
  | "close"
  | "getBounds"
  | "hide"
  | "isDestroyed"
  | "isFullScreen"
  | "isMinimized"
  | "minimize"
  | "setBounds"
  | "setFullScreen"
  | "showInactive"
>;

export function makeSurfaceWindows<Window extends SurfaceWindow>() {
  const windows = new Map<string, Window>();
  const hidden = new Map<Window, { readonly minimized: boolean }>();
  const lastBounds = new Map<string, Electron.Rectangle>();

  const show = (window: Window) => {
    const before = hidden.get(window);
    if (!before) return;
    hidden.delete(window);
    if (before.minimized) window.minimize();
    else window.showInactive();
  };
  const hide = (window: Window) => {
    if (hidden.has(window)) return;
    hidden.set(window, { minimized: window.isMinimized() });
    if (window.isFullScreen()) window.setFullScreen(false);
    else window.hide();
  };

  return {
    add(
      name: string,
      window: Window,
      workArea: Electron.Rectangle,
      workAreaAt: (bounds: Electron.Rectangle) => Electron.Rectangle = () => workArea,
    ) {
      const left = lastBounds.get(name);
      const taken = [...windows.values()]
        .filter((other) => !other.isDestroyed())
        .map((other) => other.getBounds());
      const remembered =
        left &&
        reachable(left, workAreaAt(left)) &&
        !taken.some((other) => other.x === left.x && other.y === left.y)
          ? left
          : undefined;
      windows.set(name, window);
      window.setBounds(remembered ?? cascadeBounds(window.getBounds(), taken, workArea));
    },
    remember(name: string, window: Window) {
      if (windows.get(name) !== window || window.isMinimized() || window.isFullScreen()) return;
      lastBounds.set(name, window.getBounds());
    },
    leftFullScreen(window: Window) {
      if (hidden.has(window)) window.hide();
    },
    remove(name: string, window: Window) {
      hidden.delete(window);
      if (windows.get(name) === window) windows.delete(name);
    },
    apply(state: {
      readonly windows: ReadonlyArray<{ readonly name: string; readonly visible: boolean }>;
      readonly focus: string | null;
    }): Window | null {
      const wanted = new Map(state.windows.map(({ name, visible }) => [name, visible]));
      for (const [name, window] of windows) {
        if (window.isDestroyed()) continue;
        const visible = wanted.get(name);
        if (visible === undefined) window.close();
        else if (visible) show(window);
        else hide(window);
      }
      const focused = state.focus === null ? undefined : windows.get(state.focus);
      return focused && !focused.isDestroyed() ? focused : null;
    },
  };
}

export const surfaceWindows = makeSurfaceWindows<Electron.BrowserWindow>();

const REACHABLE_EDGE = 80;

const reachable = (bounds: Electron.Rectangle, workArea: Electron.Rectangle): boolean =>
  bounds.x + bounds.width >= workArea.x + REACHABLE_EDGE &&
  bounds.x <= workArea.x + workArea.width - REACHABLE_EDGE &&
  bounds.y >= workArea.y &&
  bounds.y <= workArea.y + workArea.height - REACHABLE_EDGE;

export function cascadeBounds(
  bounds: Electron.Rectangle,
  taken: ReadonlyArray<Pick<Electron.Rectangle, "x" | "y">>,
  workArea: Electron.Rectangle,
): Electron.Rectangle {
  const width = Math.min(bounds.width, Math.floor(workArea.width * LARGEST_SHARE));
  const height = Math.min(bounds.height, Math.floor(workArea.height * LARGEST_SHARE));
  const centerX = workArea.x + Math.floor((workArea.width - width) / 2);
  const centerY = workArea.y + Math.floor((workArea.height - height) / 2);
  const wrap = (center: number, start: number, room: number, step: number) =>
    start + ((center - start + step * CASCADE_STEP) % (room + 1));
  for (let step = 0; step <= taken.length; step += 1) {
    const x = wrap(centerX, workArea.x, workArea.width - width, step);
    const y = wrap(centerY, workArea.y, workArea.height - height, step);
    if (!taken.some((other) => other.x === x && other.y === y)) return { x, y, width, height };
  }
  for (let y = workArea.y; y <= workArea.y + workArea.height - height; y += SCAN_STEP) {
    for (let x = workArea.x; x <= workArea.x + workArea.width - width; x += SCAN_STEP) {
      if (!taken.some((other) => other.x === x && other.y === y)) return { x, y, width, height };
    }
  }
  return { x: centerX, y: centerY, width, height };
}

export const isSurfaceWindowContents = (webContentsId: number): boolean =>
  surfaceContentsIds.has(webContentsId);

export const isSurfaceWindowSender = (event: {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}): boolean =>
  surfaceContentsIds.has(event.sender.id) &&
  Electron.webContents.fromId(event.sender.id)?.mainFrame === event.senderFrame;

export function surfaceWindowRequest(
  url: string,
  applicationUrl: string,
): { readonly unfocused: boolean } | null {
  const target = URL.parse(url);
  const app = URL.parse(applicationUrl);
  if (!target || !app || target.protocol !== app.protocol || target.host !== app.host) return null;
  const route = target.hash.startsWith("#/")
    ? target.hash.slice(1)
    : target.pathname + target.search;
  const queryStart = route.indexOf("?");
  const path = queryStart < 0 ? route : route.slice(0, queryStart);
  if (path !== SURFACE_PATH) return null;
  const surface = new URLSearchParams(queryStart < 0 ? "" : route.slice(queryStart)).get("surface");
  let unfocused = false;
  try {
    unfocused = surface !== null && JSON.parse(surface)?.unfocused === "1";
  } catch {}
  return { unfocused };
}

export function surfaceWindowOpenResponse(
  details: Electron.HandlerDetails,
  options: {
    readonly applicationUrl: string;
    readonly webPreferences: Electron.WebPreferences;
    readonly backgroundColor: string;
  },
): Electron.WindowOpenHandlerResponse | null {
  if (!surfaceWindowRequest(details.url, options.applicationUrl)) return null;
  return {
    action: "allow",
    outlivesOpener: false,
    overrideBrowserWindowOptions: {
      show: false,
      autoHideMenuBar: true,
      backgroundColor: options.backgroundColor,
      webPreferences: options.webPreferences,
    },
  };
}

export function adoptSurfaceWindow(
  main: Electron.BrowserWindow,
  child: Electron.BrowserWindow,
  options: {
    readonly url: string;
    readonly frameName: string;
    readonly applicationUrl: string;
    readonly onClosed: (webContentsId: number) => void;
  },
): void {
  const request = surfaceWindowRequest(options.url, options.applicationUrl);
  if (!request) return;
  const contents = child.webContents;
  const contentsId = contents.id;
  surfaceContentsIds.add(contentsId);
  contents.once("destroyed", () => {
    surfaceContentsIds.delete(contentsId);
    options.onClosed(contentsId);
  });

  contents.on("will-attach-webview", (event, webPreferences, params) => {
    main.webContents.emit("will-attach-webview", event, webPreferences, params);
  });
  contents.on("did-attach-webview", (event, guest) => {
    main.webContents.emit("did-attach-webview", event, guest);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void Electron.shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (surfaceWindowRequest(url, options.applicationUrl)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void Electron.shell.openExternal(url);
  });

  const closeWithMain = () => {
    if (!child.isDestroyed()) child.close();
  };
  const name = options.frameName;
  const remember = () => surfaceWindows.remember(name, child);
  main.once("closed", closeWithMain);
  child.on("move", remember);
  child.on("resize", remember);
  child.on("leave-full-screen", () => surfaceWindows.leftFullScreen(child));
  child.once("closed", () => {
    main.removeListener("closed", closeWithMain);
    surfaceWindows.remove(name, child);
  });
  const workAreaAt = (bounds: Electron.Rectangle) =>
    Electron.screen.getDisplayMatching(bounds).workArea;
  surfaceWindows.add(name, child, workAreaAt(main.getBounds()), workAreaAt);
  if (request.unfocused) child.showInactive();
  else child.show();
}
