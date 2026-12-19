import { describe, expect, it } from "vite-plus/test";
import {
  instructionSources,
  preparePublication,
  classifyInstructionDraft,
} from "@t3tools/shared/globalInstructions";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import {
  instructionEditorAtom,
  instructionEditor,
  instructionProjects,
} from "@t3tools/client-runtime/global-instructions";
import { EnvironmentId, ProjectId, type VcsPublishFileInput } from "@t3tools/contracts";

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
      relativePath: source,
      original: draft.original,
      contents: draft.contents,
    });
  });
});

it("keeps a native instruction draft on its original host and only publishes a current writable source once", async () => {
  const registry = AtomRegistry.make();
  const project = {
    environmentId: EnvironmentId.make("home"),
    id: ProjectId.make("lstack"),
    title: "Lstack",
    workspaceRoot: "/repos/Lstack",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const elsewhere = { ...project, environmentId: EnvironmentId.make("away") };
  const path = "AGENTS.claude.md";
  const atom = instructionEditorAtom(project, path);
  const sent: Array<{ environmentId: string; input: VcsPublishFileInput }> = [];
  const published = {
    status: "published",
    commit: "abc",
    branch: "main",
    checkoutUpdated: true,
  } as const;
  const replies = [{ status: "source-changed" } as const, published];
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
      allowed: true,
      publish: async (command) => {
        sent.push(command);
        return AsyncResult.success(replies.shift() ?? published);
      },
      refresh: () => {},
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
    expect(sent).toEqual([
      {
        environmentId: "home",
        input: { cwd: "/repos/Lstack", relativePath: path, original: "old", contents: "new" },
      },
    ]);
    expect(view().text).toBe("new");
    await view().publish();
    expect(registry.get(atom)).toMatchObject({ draft: null, busy: false, published });
    expect(view("new").text).toBe("new");
  } finally {
    registry.dispose();
  }
});
