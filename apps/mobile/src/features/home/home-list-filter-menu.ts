import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { mSource, msg } from "gt-react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import type { ThreadListView } from "../threads/threadList";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly icon: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>,
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
}

export type ThreadListViewCounts = Readonly<Record<Exclude<ThreadListView, "inbox">, number>>;

export interface ThreadListSection {
  readonly view: Exclude<ThreadListView, "inbox">;
  readonly title: string;
  readonly icon: AppSymbolName;
  readonly count: number;
}

const SECTIONS = [
  {
    view: "ready",
    icon: "checkmark.circle",
    label: msg({ context: "thread list section" })`Ready`,
  },
  {
    view: "idle",
    icon: "tray.and.arrow.down",
    label: msg({ context: "thread list section" })`Idle`,
  },
  {
    view: "running",
    icon: "circle.dashed",
    label: msg({ context: "thread list section" })`Running`,
  },
  { view: "input", icon: "questionmark.circle.fill", label: msg("Awaiting Input") },
  { view: "ask", icon: "questionmark.circle.fill", label: msg("Ask") },
  { view: "waiting", icon: "clock", label: msg({ context: "thread list section" })`Waiting` },
  {
    view: "pullRequest",
    icon: PullRequestGlyph.pullRequest,
    label: msg({ context: "thread list section" })`Awaiting PR`,
  },
  { view: "snoozed", icon: "moon", label: msg({ context: "thread list section" })`Snoozed` },
  {
    view: "settled",
    icon: "checkmark.circle",
    label: msg({ context: "thread list section" })`Settled`,
  },
] as const;

/** Each section that holds a thread or is the one on screen. */
export function threadListSections(
  counts: ThreadListViewCounts,
  current: ThreadListView,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ThreadListSection> {
  return SECTIONS.flatMap((section) =>
    section.view === "ready" ||
    section.view === "idle" ||
    section.view === "running" ||
    counts[section.view] > 0 ||
    section.view === current
      ? [
          {
            view: section.view,
            title: resolve(section.label),
            icon: section.icon,
            count: counts[section.view],
          },
        ]
      : [],
  );
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly onSelectThreads?: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const items: AppBarMenuItem[] = [
    ...(props.onSelectThreads
      ? [
          {
            id: "select-threads",
            title: resolve(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: props.onSelectThreads,
          },
        ]
      : []),
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.icon,
          selected: props.selectedEnvironmentId === environment.environmentId,
          onPress: () => props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  return items;
}
