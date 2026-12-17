import { describe, expect, it } from "vite-plus/test";
import {
  instructionSources,
  preparePublication,
  classifyInstructionDraft,
  instructionPublication,
  instructionRetry,
} from "@t3tools/shared/globalInstructions";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import {
  instructionEditorAtom,
  instructionEditor,
  instructionProjects,
} from "@t3tools/client-runtime/global-instructions";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  ProviderInstanceId,
} from "@t3tools/contracts";

describe("Lstack instructions", () => {
  it("only offers provider-specific sources and one file per shared skill", () => {
    expect(
      instructionSources([
        { kind: "directory", path: "skills/release" },
        { kind: "directory", path: "skills/../other" },
        { kind: "directory", path: "skills\\review" },
        { kind: "file", path: "skills/README.md" },
      ]),
    ).toEqual([
      "AGENTS.chatgpt.md",
      "AGENTS.claude.md",
      "AGENTS.antigravity.md",
      "skills/release/SKILL.md",
      "skills/review/SKILL.md",
    ]);
  });
  it("distinguishes an applied publication from a conflicting edit and a disconnected source", () => {
    const draft = { original: "before", contents: "after" };
    expect(classifyInstructionDraft(draft, "before")).toBe("draft");
    expect(classifyInstructionDraft(draft, "after")).toBe("applied");
    expect(classifyInstructionDraft(draft, "other")).toBe("conflict");
    expect(classifyInstructionDraft(draft, undefined)).toBe("offline");
  });
  it("keeps an exact selected revision and prevents publishing another file or stale draft", () => {
    const source = "AGENTS.claude.md";
    const draft = { original: "abc", contents: "one\n```\n\n" };
    expect(preparePublication(source, draft, "def")).toBeNull();
    expect(preparePublication("AGENTS.md", draft, "abc")).toBeNull();
    expect(preparePublication("skills/../SKILL.md", draft, "abc")).toBeNull();
    const result = preparePublication(source, draft, draft.original);
    expect(result).toEqual({
      path: source,
      originalSha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      contents: draft.contents,
    });
  });
});

it("publishes exactly one source in an isolated checkout and retries without another push", () => {
  const threadId = ThreadId.make("publish");
  const messageId = MessageId.make("message");
  const change = preparePublication(
    "AGENTS.claude.md",
    { original: "old", contents: "updated" },
    "old",
  )!;
  const turn = instructionPublication({
    threadId,
    messageId,
    modelSelection: { instanceId: ProviderInstanceId.make("provider"), model: "model" },
    runtimeMode: "approval-required",
    title: "publish",
    projectId: ProjectId.make("Lstack"),
    cwd: "/repo",
    change,
  });
  expect(turn.bootstrap.prepareWorktree).toEqual({
    projectCwd: "/repo",
    baseBranch: "origin/main",
    startFromOrigin: true,
    requireWorktree: true,
  });
  expect(turn.bootstrap.runSetupScript).toBe(false);
  expect(turn.message.text).toContain(JSON.stringify(change));
  const retry = instructionRetry({ id: threadId, runtimeMode: "approval-required" }, messageId);
  expect(retry.threadId).toBe(threadId);
  expect(retry.message.text).toContain("Do not edit files or push");
  expect(retry).not.toHaveProperty("bootstrap");
});

it("keeps a native instruction draft on its original host and only publishes a current writable source once", async () => {
  const registry = AtomRegistry.make();
  const project = {
    environmentId: EnvironmentId.make("home"),
    id: ProjectId.make("lstack"),
    title: "Lstack",
    workspaceRoot: "/repos/Lstack",
    defaultModelSelection: { instanceId: ProviderInstanceId.make("provider"), model: "model" },
    scripts: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const elsewhere = { ...project, environmentId: EnvironmentId.make("away") };
  const path = "AGENTS.claude.md";
  const atom = instructionEditorAtom(project, path);
  const launches: string[] = [];
  const view = (contents = "old", readOnly = false) =>
    instructionEditor({
      registry,
      project,
      path,
      editor: registry.get(atom),
      file: {
        relativePath: path,
        contents,
        byteLength: contents.length,
        truncated: false,
        readOnly,
      },
      settings: undefined,
      threads: [],
      allowed: true,
      title: "publish",
      threadId: () => ThreadId.make("t"),
      messageId: () => MessageId.make("m"),
      launch: async ({ environmentId }) => {
        launches.push(environmentId);
        return AsyncResult.success(undefined);
      },
    });
  try {
    expect(instructionProjects([project, elsewhere], project.environmentId)).toEqual([project]);
    view().change("new");
    expect(view().text).toBe("new");
    expect(registry.get(instructionEditorAtom(elsewhere, path)).draft).toBeNull();
    expect(view("other").canPublish).toBe(false);
    expect(view("old", true).canPublish).toBe(false);
    const ready = view();
    await Promise.all([ready.publish(), ready.publish()]);
    expect(launches).toEqual(["home"]);
    expect(view().canPublish).toBe(false);
    expect(view("new").state).toBe("applied");
  } finally {
    registry.dispose();
  }
});
