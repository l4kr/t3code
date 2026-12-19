import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type ProjectSearchEntriesResult } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const searches = vi.hoisted(() => ({
  atoms: new Map<string, unknown>(),
  host: null as EnvironmentId | null,
  requested: [] as string[],
}));

const primaryEnvironmentId = EnvironmentId.make("primary");
const activeThreadRef = {
  environmentId: primaryEnvironmentId,
  threadId: ThreadId.make("thread-1"),
} as const;

vi.mock(import("../../hooks/useActiveProjectTarget"), () => ({
  useActiveProjectTarget: () => ({
    environmentId: searches.host ?? primaryEnvironmentId,
    cwd: "/repo",
    projectName: "demo-app",
    threadRef: { ...activeThreadRef, environmentId: searches.host ?? primaryEnvironmentId },
  }),
}));
vi.mock(import("../../state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("../../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      searchEntries: ((target: { environmentId: string; input: { query: string } }) => {
        searches.requested.push(target.input.query);
        return searches.atoms.get(JSON.stringify([target.environmentId, target.input.query]));
      }) as unknown as typeof actual.projectEnvironment.searchEntries,
    },
  };
});

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { ProjectFilePicker } from "./ProjectFilePicker";

function searchAtom(query: string, host = primaryEnvironmentId) {
  const atom = Atom.make<AsyncResult.AsyncResult<ProjectSearchEntriesResult, Error>>(
    AsyncResult.initial(true),
  ).pipe(Atom.keepAlive);
  searches.atoms.set(JSON.stringify([host, query]), atom);
  return atom;
}

function fileResults(...paths: ReadonlyArray<string>) {
  return AsyncResult.success({
    entries: paths.map((path) => ({ path, kind: "file" as const })),
    truncated: false,
  });
}

function resetSearches() {
  searches.atoms.clear();
  searches.requested.length = 0;
  return AtomRegistry.make();
}

describe("useProjectFilePickerQuery", () => {
  it("never offers a previous host's result while the same search loads on a new host", async () => {
    const registry = resetSearches();
    const host = EnvironmentId.make("other-repo");
    const a = searchAtom("");
    const b = searchAtom("", host);
    const setOpen = vi.fn();
    const picker = () => (
      <RegistryContext.Provider value={registry}>
        <ProjectFilePicker setOpen={setOpen} />
      </RegistryContext.Provider>
    );
    using _reset = {
      [Symbol.dispose]: () => {
        searches.host = null;
        registry.dispose();
      },
    };
    await using screen = await render(picker(), { router: false });
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    registry.set(a, fileResults("src/old.ts", "src/shared.ts"));
    await expect.element(screen.getByRole("option", { name: /old\.ts/ })).toBeVisible();
    searches.host = host;
    await screen.rerender(picker());
    expect(screen.container.textContent).not.toContain("old.ts");
    await userEvent.keyboard("{Enter}");
    expect(openFile).not.toHaveBeenCalled();
    registry.set(b, fileResults("src/shared.ts"));
    await expect.element(screen.getByRole("option", { name: /shared\.ts/ })).toBeVisible();
    registry.set(a, fileResults("src/delayed.ts"));
    await userEvent.keyboard("{Enter}");
    expect(openFile).toHaveBeenCalledExactlyOnceWith(
      { ...activeThreadRef, environmentId: host },
      "src/shared.ts",
    );
  });

  it("ignores stale Enter/click while a narrower search loads and opens the highlighted result once it arrives", async () => {
    const registry = resetSearches();
    const initial = searchAtom("");
    const narrowedMulti = searchAtom("d");
    const narrowedSingle = searchAtom("de");
    const setOpen = vi.fn();

    // Isolated picker test; no router navigation is exercised.
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ProjectFilePicker setOpen={setOpen} />
      </RegistryContext.Provider>,
      { router: false },
    );
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});

    await vi.waitFor(() => expect(searches.requested).toContain(""));
    registry.set(initial, fileResults("src/alpha.ts", "src/beta.ts", "src/gamma.ts"));
    await expect.element(screen.getByRole("option", { name: /beta\.ts/ })).toBeVisible();

    const search = screen.getByPlaceholder("Search files…");
    await userEvent.type(search, "d");
    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => expect(searches.requested).toContain("d"));

    registry.set(narrowedMulti, fileResults("src/alpha.ts", "src/delta.ts"));
    await expect
      .element(screen.getByRole("option", { name: /delta\.ts/ }))
      .toHaveAttribute("data-active", "true");

    await userEvent.type(search, "e");
    await vi.waitFor(() => expect(searches.requested).toContain("de"));

    await userEvent.keyboard("{Enter}");
    await screen.getByRole("option", { name: /alpha\.ts/ }).click();
    expect(openFile).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();

    await userEvent.keyboard("{ArrowDown}");

    registry.set(narrowedSingle, fileResults("src/delta.ts"));
    await expect
      .element(screen.getByRole("option", { name: /delta\.ts/ }))
      .toHaveAttribute("data-active", "true");

    await userEvent.keyboard("{Enter}");
    expect(openFile).toHaveBeenCalledExactlyOnceWith(activeThreadRef, "src/delta.ts");
    expect(setOpen).toHaveBeenCalledWith(false);
  });
});
