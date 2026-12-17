import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";
import { askTurn, paletteFileTargets } from "./CommandPaletteAsk.logic";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const project = {
  id: ProjectId.make("p"),
  environmentId: here,
  title: "App",
  workspaceRoot: "/src",
};

describe("Ask and search", () => {
  it("keeps identical paths on different machines distinct, prefers the current checkout and skips unauthorized roots", () => {
    const active = { environmentId: there, projectId: project.id, worktreePath: "/work/feature" };
    const projects = [
      project,
      { ...project, environmentId: there },
      { ...project, environmentId: EnvironmentId.make("denied") },
      { ...project, id: ProjectId.make("legacy-scratch"), workspaceRoot: "/private" },
      {
        ...project,
        id: ProjectId.make("scratch"),
        isScratch: true as const,
        workspaceRoot: "/scratch",
      },
    ];
    const scratchRoots = new Map([[here, "/private"]]);
    expect(
      paletteFileTargets(projects, active, new Set([here, there]), scratchRoots).map((target) => [
        target.environmentId,
        target.cwd,
        target.current,
      ]),
    ).toEqual([
      [there, "/work/feature", true],
      [here, "/src", false],
      [there, "/src", false],
    ]);
    expect(
      paletteFileTargets(projects, active, new Set([here]), scratchRoots).map(
        (target) => target.environmentId,
      ),
    ).toEqual([here]);
  });

  it("launches a new approval-gated scratch conversation with the displayed provider and no implicit thread context", () => {
    const modelSelection = { instanceId: ProviderInstanceId.make("existing"), model: "configured" };
    const projectId = ProjectId.make("scratch");
    const input = {
      text: "  Check the build  ",
      projectId,
      threadId: ThreadId.make("ask-33bebeba-7fa8-4321-9ecc-a0be5aca863d"),
      messageId: MessageId.make("message"),
      modelSelection,
      createdAt: "2026-03-01T00:00:00.000Z",
    };
    const turn = askTurn(input);
    expect(turn.message).toEqual({
      role: "user",
      messageId: "message",
      text: "Check the build",
      attachments: [],
    });
    expect(turn.runtimeMode).toBe("approval-required");
    expect(turn.bootstrap?.createThread).toMatchObject({
      modelSelection,
      projectId,
      runtimeMode: "approval-required",
      worktreePath: null,
      branch: null,
    });
    expect(turn.bootstrap).not.toHaveProperty("prepareWorktree");
    const reference = threadContextRecord(
      { environmentId: here, threadId: ThreadId.make("prior") },
      "Prior test",
    );
    const linked = askTurn({ ...input, reference });
    expect(linked.message).toMatchObject({ context: { records: [reference] } });
    expect(linked.message.text).toContain(`t3-context://v1/thread/${reference.contextId}`);
    expect(linked.titleSeed).toBe("Check the build");
  });
});
