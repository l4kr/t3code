import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { environmentProjects } from "../../state/projects";
import { environmentSummaries } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { ProjectReleaseOverview } from "./ProjectReleaseOverview";

it("compares releases across hosts on demand and opens the queue of a project with no idle threads", async ({
  onTestFinished,
}) => {
  const hosts = ["local", "remote", "offline", "limited"].map((name) => EnvironmentId.make(name));
  const id = ProjectId.make("app");
  const projects = hosts.map((environmentId) => ({
    id,
    environmentId,
    title: "Clock",
    workspaceRoot: "/repo",
  }));
  const threads = [
    { environmentId: hosts[0], projectId: id, remoteWorking: true },
    { environmentId: hosts[0], projectId: id, runtime: null, latestRun: null },
    { environmentId: hosts[1], projectId: id, remoteWorking: true, archivedAt: "2026-01-01" },
  ];
  const atom = (environmentId: EnvironmentId) =>
    vcsEnvironment.projectReleases({ environmentId, input: { cwd: "/repo" } });
  const seed = { skipInitialRun: true };
  const registry = AtomRegistry.make({
    defaultIdleTTL: 60000,
    initialValues: [
      [environmentProjects.projectsAtom, projects, seed],
      [environmentThreadShells.visibleThreadShellsAtom, threads, seed],
      [
        environmentSummaries.identitiesAtom,
        hosts.map((environmentId) => ({ environmentId, label: environmentId })),
        seed,
      ],
      [
        environmentSummaries.connectedEnvironmentIdsAtom,
        hosts.filter((id) => id !== "offline"),
        seed,
      ],
      ...hosts.map(
        (id) =>
          [
            atom(id),
            AsyncResult.success({
              isRepo: true,
              targetRef: "origin/main",
              latestReleaseTag: id === "remote" ? "v4.0" : "v2.0",
              releaseQueue: {
                staged:
                  id === "remote"
                    ? [
                        {
                          title: "Pending fix",
                          threadId: "fix",
                          revision: "ff000001",
                          base: "ff000000",
                          count: 2,
                        },
                      ]
                    : [],
                current:
                  id === "local"
                    ? { mode: "preview", threadId: "build", target: "device", revisions: [] }
                    : null,
                targetHead: "ff000002",
                history:
                  id === "remote"
                    ? [
                        {
                          mode: "preview",
                          threadId: "test",
                          target: "test machine",
                          revision: "ff000003",
                          base: "ff000000",
                          result: "ff000004",
                          revisions: ["ff000001"],
                          proof: {
                            result: "ff000004",
                            checks: "smoke tests",
                            delivery: "installed",
                            open: "Start Clock",
                            stop: "Exit Clock",
                            running: "health probe 200",
                          },
                        },
                      ]
                    : [],
              },
            }),
            seed,
          ] as const,
      ),
    ],
  });
  onTestFinished(() => registry.dispose());
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  const permission = vi
    .spyOn(vcsEnvironment.releaseQueue, "permissionAtom")
    .mockImplementation((id) => (id === "limited" ? denied : allowed));
  onTestFinished(() => {
    permission.mockRestore();
  });
  const subscribed = () => hosts.filter((id) => registry.getNodes().get(atom(id))?.listeners.size);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <textarea aria-label="Draft" defaultValue="Keep my draft" />
      <ProjectReleaseOverview />
    </RegistryContext.Provider>,
  );
  expect(subscribed()).toEqual([]);
  const trigger = screen.getByRole("button", { name: "Projects" });
  await trigger.click();
  const local = page.getByRole("row", { name: /Clock local/ });
  const remote = page.getByRole("row", { name: /Clock remote/ });
  await expect.element(local.getByRole("cell").nth(0)).toHaveTextContent("2");
  await expect.element(local.getByRole("cell").nth(1)).toHaveTextContent("1");
  await expect.element(local.getByRole("cell").nth(2)).toHaveTextContent("0");
  await expect.element(local.getByRole("button")).toHaveTextContent("Preview…");
  await expect.element(remote.getByRole("cell").nth(0)).toHaveTextContent("0");
  await expect.element(remote.getByRole("cell").nth(1)).toHaveTextContent("0");
  await expect.element(remote.getByRole("cell").nth(2)).toHaveTextContent("1");
  await expect.element(remote.getByRole("button")).toHaveTextContent("Preview · ff000004");
  await expect
    .element(page.getByRole("row", { name: /Clock offline/ }).getByText("Offline", { exact: true }))
    .toHaveTextContent("Offline");
  await expect
    .element(page.getByRole("row", { name: /Clock limited/ }).getByText("Read-only"))
    .toHaveTextContent("Read-only");
  expect(subscribed()).toEqual(["local", "remote"]);
  await remote.getByRole("button").click();
  const queue = page.getByRole("dialog", { name: "Staged" });
  await expect.element(queue.getByText("Pending fix")).toBeVisible();
  expect(queue.getByText("origin/main").query()).not.toBeNull();
  expect(queue.getByText("v4.0").query()).not.toBeNull();
  await expect.element(queue.getByRole("button", { name: "Ship preview" })).not.toBeInTheDocument();
  await queue.getByText("History").click();
  await expect.element(queue.getByText("ff000000 → ff000002")).toBeVisible();
  await expect.element(queue.getByText("Agent report")).toBeVisible();
  await expect.element(queue.getByText("Running")).toBeVisible();
  await expect.element(queue.getByText("health probe 200")).toBeVisible();
  await expect.element(queue.getByText("Start Clock")).toBeVisible();
  await expect.element(queue.getByText("Exit Clock")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(queue).not.toBeInTheDocument();
  await expect.element(screen.getByRole("textbox", { name: "Draft" })).toHaveValue("Keep my draft");
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  await expect.element(trigger).toHaveFocus();
  expect(subscribed()).toEqual([]);
});
