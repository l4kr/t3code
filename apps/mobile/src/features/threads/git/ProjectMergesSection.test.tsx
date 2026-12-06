import type { VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Row = { icon?: string; leading?: ReactNode; label: string; meta?: ReactNode };
type SymbolProps = { name: string; tintColorClassName?: string };
const state = vi.hoisted(() => ({
  section: null as { title?: string; titleIcon?: ReactNode; footer?: string } | null,
  rows: [] as Row[],
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/ui/ListSection", () => ({
  ListSection: (props: {
    title?: string;
    titleIcon?: ReactNode;
    footer?: string;
    children: ReactNode;
  }) => {
    state.section = { title: props.title, titleIcon: props.titleIcon, footer: props.footer };
    return props.children;
  },
}));
vi.mock("../../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (props: Row) => {
    state.rows.push(props);
    return null;
  },
}));
vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: (props: SymbolProps) => `symbol:${props.name}:${props.tintColorClassName}`,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/RelativeTime", () => ({
  RelativeTime: (props: { timestamp: string }) => `age:${props.timestamp}`,
}));

import { ProjectMergesSection } from "./ProjectMergesSection";

const merges = [
  { sha: "a1b2c3d4", shortSha: "a1b2c3d", subject: "feat: tracker", committedAt: "t1" },
  { sha: "0f9e8d7c", shortSha: "0f9e8d7", subject: "fix: tags", committedAt: "t2" },
];

function renderSection(input: Partial<VcsProjectReleaseStatusResult>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.section = null;
  state.rows = [];
  const releases: VcsProjectReleaseStatusResult = {
    isRepo: true,
    branch: "main",
    targetRef: "origin/main",
    latestReleaseTag: "v1.2.3",
    latestReleaseAt: "t0",
    unshippedCount: 0,
    commits: [],
    hasMoreCommits: false,
    ...input,
  };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<ProjectMergesSection releases={releases} />));
  return () => act(() => root.unmount());
}

function text(meta: ReactNode) {
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(meta));
  const text = host.textContent;
  act(() => root.unmount());
  return text;
}

it("titles waiting merges with a violet merge glyph and the release they follow", () => {
  const unmount = renderSection({ unshippedCount: 2, commits: merges });
  expect(state.section?.title).toBe("2 merges since v1.2.3");
  expect(text(state.section?.titleIcon)).toBe(
    "symbol:arrow.triangle.merge:accent-adaptive-violet-600-400",
  );
  unmount();
});

it("lists each unshipped merge with its short SHA and age, then the release", () => {
  const unmount = renderSection({ unshippedCount: 2, commits: merges });
  expect(state.rows.map((row) => row.label)).toEqual(["feat: tracker", "fix: tags", "v1.2.3"]);
  expect(text(state.rows[0]!.meta)).toBe("a1b2c3d · age:t1");
  expect(state.rows[2]!.icon).toBe("tag");
  expect(text(state.rows[2]!.meta)).toBe("age:t0");
  unmount();
});

it("says how many merges the list leaves out", () => {
  const unmount = renderSection({ unshippedCount: 42, commits: merges, hasMoreCommits: true });
  expect(state.section?.footer).toBe("+40 more");
  unmount();
});

it("counts every merge when nothing was released yet", () => {
  const unmount = renderSection({
    latestReleaseTag: null,
    latestReleaseAt: null,
    unshippedCount: 1,
    commits: merges.slice(0, 1),
  });
  expect(state.section?.title).toBe("1 merge");
  expect(state.rows.map((row) => row.label)).toEqual(["feat: tracker"]);
  unmount();
});

it("marks the latest release shipped in emerald when nothing waits", () => {
  const unmount = renderSection({});
  expect(state.section?.title).toBeUndefined();
  expect(state.rows.map((row) => row.label)).toEqual(["v1.2.3"]);
  expect(text(state.rows[0]!.leading)).toBe(
    "symbol:checkmark.circle:accent-adaptive-emerald-600-400",
  );
  expect(text(state.rows[0]!.meta)).toBe("Shipped · age:t0");
  unmount();
});

it("renders nothing outside a Git repository", () => {
  const unmount = renderSection({ isRepo: false, latestReleaseTag: null, latestReleaseAt: null });
  expect(state.section).toBeNull();
  unmount();
});
