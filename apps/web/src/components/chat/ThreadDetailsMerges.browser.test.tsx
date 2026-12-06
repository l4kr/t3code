import { EnvironmentId, type VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  releases: null as unknown,
  canFetch: true,
  fetch: vi.fn(),
}));

vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const idle = Atom.make(undefined);
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      projectReleases: (() => state.releases) as never,
      fetchProjectReleases: {
        ...actual.vcsEnvironment.fetchProjectReleases,
        permissionAtom: (() => (state.canFetch ? allowed : denied)) as never,
      },
    },
    vcsProjectReleasesRevalidation: (() => idle) as never,
  };
});

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => state.fetch) as never,
}));

import { fakeTimers, render } from "../../../test/render";
import { setLocalStorageItem } from "../../hooks/useLocalStorage";
import { toastManager } from "../ui/toast";
import { THREAD_DETAILS_MERGES_EXPANDED_KEY, ThreadDetailsMerges } from "./ThreadDetailsMerges";

const environmentId = EnvironmentId.make("environment");
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function releases(input: Partial<VcsProjectReleaseStatusResult>, options?: { canFetch?: boolean }) {
  localStorage.clear();
  state.canFetch = options?.canFetch ?? true;
  state.fetch.mockReset();
  state.fetch.mockResolvedValue({ _tag: "Success", value: undefined });
  state.releases = Atom.make(
    AsyncResult.success({
      isRepo: true,
      branch: "main",
      targetRef: "origin/main",
      latestReleaseTag: "v1.2.3",
      latestReleaseAt: hoursAgo(72),
      unshippedCount: 0,
      commits: [],
      hasMoreCommits: false,
      ...input,
    } satisfies VcsProjectReleaseStatusResult),
  );
}

const twoMerges = [
  {
    sha: "a1b2c3d4e5f6",
    shortSha: "a1b2c3d",
    subject: "feat(web): merge tracker",
    committedAt: hoursAgo(2),
  },
  {
    sha: "0f9e8d7c6b5a",
    shortSha: "0f9e8d7",
    subject: "fix(server): watch tags",
    committedAt: hoursAgo(5),
  },
];

it("marks the latest release shipped when nothing waits, with no list to open", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 0, commits: [] });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByText("v1.2.3", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Shipped", { exact: true })).toBeInTheDocument();
  await expect.element(page.getByText("3d", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { expanded: false })).not.toBeInTheDocument();
  await expect.element(page.getByRole("list")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .toBeInTheDocument();
});

it("offers a fetch instead of claiming no releases when it found neither merges nor a release", async () => {
  releases({ latestReleaseTag: null, latestReleaseAt: null, unshippedCount: 0, commits: [] });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
    );
    await expect
      .element(page.getByRole("button", { name: "Fetch merges and releases" }))
      .toBeVisible();
    await expect.element(page.getByText("No releases")).not.toBeInTheDocument();
  }
  releases(
    { latestReleaseTag: null, latestReleaseAt: null, unshippedCount: 0, commits: [] },
    { canFetch: false },
  );
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  expect(screen.container.textContent).toBe("");
});

it("shows how many merges wait to ship apart from the release tag they follow", async () => {
  releases({ unshippedCount: 2, commits: twoMerges, latestReleaseTag: "v0.1.14-l4kr.3" });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v0.1.14-l4kr.3" });
  await expect.element(summary).toBeVisible();
  await expect.element(summary.getByText("2 merges", { exact: true })).toBeVisible();
  await expect.element(summary.getByText("v0.1.14-l4kr.3", { exact: true })).toBeVisible();
});

it("counts every merge when the project was never released", async () => {
  releases({
    latestReleaseTag: null,
    latestReleaseAt: null,
    unshippedCount: 1,
    commits: twoMerges.slice(0, 1),
  });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "1 merge", exact: true });
  await expect.element(summary).toBeVisible();
  await summary.click();
  await expect.element(page.getByText("feat(web): merge tracker")).toBeVisible();
  await expect.element(page.getByText("v1.2.3")).not.toBeInTheDocument();
});

it("lists what waits to ship and the release it follows", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v1.2.3" });
  await expect.element(page.getByText("feat(web): merge tracker")).not.toBeInTheDocument();
  await summary.click();
  await expect.element(summary).toHaveAttribute("aria-expanded", "true");
  const list = page.getByRole("list", { name: "Unshipped merges" });
  await expect.element(list.getByText("feat(web): merge tracker")).toBeVisible();
  await expect.element(list.getByText("fix(server): watch tags")).toBeVisible();
  await expect.element(list.getByText("v1.2.3")).toBeVisible();
  await summary.click();
  await expect.element(page.getByText("feat(web): merge tracker")).not.toBeInTheDocument();
});

it("names each merge's short SHA when the user hovers it", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await userEvent.hover(page.getByText("feat(web): merge tracker"));
  await expect.element(page.getByText("a1b2c3d")).toBeVisible();
});

it("names each merge's short SHA to keyboard users", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const merge = page.getByRole("button", { name: /feat\(web\): merge tracker/ });
  await userEvent.tab();
  await userEvent.tab();
  await userEvent.tab();
  await expect.element(merge).toHaveFocus();
  await expect.element(page.getByText("a1b2c3d")).toBeVisible();
});

it("opens a merge in place to show its full subject and short SHA without hovering", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const list = page.getByRole("list", { name: "Unshipped merges" });
  const merge = list.getByRole("button", { name: /feat\(web\): merge tracker/ });
  await expect.element(merge).toHaveAttribute("aria-expanded", "false");
  await merge.click();
  await expect.element(merge).toHaveAttribute("aria-expanded", "true");
  await expect.element(list.getByText("a1b2c3d")).toBeVisible();
  await merge.click();
  await expect.element(list.getByText("a1b2c3d")).not.toBeInTheDocument();
});

it("keeps the release and its age in view while the user reaches for fetch", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 0, commits: [] });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
    );
    const fetchButton = page.getByRole("button", { name: "Fetch merges and releases" });
    await userEvent.hover(fetchButton);
    await expect.element(page.getByText("v1.2.3", { exact: true })).toBeVisible();
    await expect.element(page.getByText("3d", { exact: true })).toBeVisible();
  }
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v1.2.3" });
  await userEvent.hover(summary);
  await expect.element(summary.getByText("v1.2.3", { exact: true })).toBeVisible();
  await userEvent.tab();
  await userEvent.tab();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .toHaveFocus();
  await expect.element(summary.getByText("v1.2.3", { exact: true })).toBeVisible();
});

it("shows how long ago each merge and the release landed", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const rows = Array.from(screen.container.querySelectorAll("li"), (row) => row.textContent);
  expect(rows).toEqual(["feat(web): merge tracker2h", "fix(server): watch tags5h", "v1.2.33d"]);
});

it("keeps the list open where the user left it", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
    );
    await page.getByRole("button", { name: "2 merges since v1.2.3" }).click();
    await expect.element(page.getByText("feat(web): merge tracker")).toBeVisible();
  }
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByText("feat(web): merge tracker")).toBeVisible();
});

it("says how many more merges the list leaves out", async () => {
  releases({ unshippedCount: 42, commits: twoMerges, hasMoreCommits: true });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "42 merges since v1.2.3" }).click();
  await expect.element(page.getByText("+40 more")).toBeVisible();
});

it("fetches from the remote when the user refreshes", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "Fetch merges and releases" }).click();
  expect(state.fetch).toHaveBeenCalledWith({
    environmentId,
    input: { cwd: "/work/repo" },
  });
});

it("shows an error toast and keeps the last count when remote fetch fails", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  state.fetch.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("remote unreachable")),
  });
  using toastSpy = vi.spyOn(toastManager, "add");
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "Fetch merges and releases" }).click();
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Could not fetch merges and releases",
      description: "remote unreachable",
    }),
  );
  await expect.element(page.getByRole("button", { name: "2 merges since v1.2.3" })).toBeVisible();
});

it("hides remote fetch when the user lacks source control write permission", async () => {
  releases({ unshippedCount: 2, commits: twoMerges }, { canFetch: false });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByRole("button", { name: "2 merges since v1.2.3" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .not.toBeInTheDocument();
});

it("shows fetch when a repository has no resolved main branch yet, only if authorized", async () => {
  releases({
    isRepo: true,
    branch: null,
    targetRef: null,
    latestReleaseTag: null,
    latestReleaseAt: null,
  });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/feature-only" />,
    );
    const fetchButton = page.getByRole("button", { name: "Fetch merges and releases" });
    await expect.element(fetchButton).toBeVisible();
    await fetchButton.click();
    expect(state.fetch).toHaveBeenCalledWith({
      environmentId,
      input: { cwd: "/work/feature-only" },
    });
  }
  releases(
    {
      isRepo: true,
      branch: null,
      targetRef: null,
      latestReleaseTag: null,
      latestReleaseAt: null,
    },
    { canFetch: false },
  );
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/feature-only" />,
  );
  expect(screen.container.textContent).toBe("");
});

it("shows nothing outside a Git repository", async () => {
  releases({ isRepo: false, latestReleaseTag: null, latestReleaseAt: null });
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/plain" />,
  );
  await expect.element(page.getByRole("button", { name: /merge/ })).not.toBeInTheDocument();
  expect(screen.container.textContent).toBe("");
});
