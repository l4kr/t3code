import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AuthMcpClientAccess,
  type ExecutionEnvironmentDescriptor,
  PEER_LINK_AGENT_FILE_ROUTE,
  PEER_LINK_AGENT_FILES_ROUTE,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentFiles from "./AgentFiles.ts";
import * as AgentFileSync from "./AgentFileSync.ts";
import * as AgentFilesHttp from "./http.ts";

const START = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T00:00:00Z"));

const makeDisk = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
    const at = (file: string) => path.join(home, file);
    const write = Effect.fnUntraced(function* (file: string, contents: string | Uint8Array) {
      yield* TestClock.adjust(Duration.minutes(1));
      const now = yield* DateTime.nowAsDate;
      yield* fs.makeDirectory(path.dirname(at(file)), { recursive: true });
      yield* typeof contents === "string"
        ? fs.writeFileString(at(file), contents)
        : fs.writeFile(at(file), contents);
      yield* fs.utimes(at(file), now, now);
    });
    return {
      home,
      at,
      write,
      read: (file: string) => fs.readFileString(at(file)).pipe(Effect.orElseSucceed(() => null)),
      remove: (file: string) =>
        TestClock.adjust(Duration.minutes(1)).pipe(
          Effect.andThen(fs.remove(at(file), { recursive: true })),
        ),
    };
  });

const layerFiles = (home: string) =>
  AgentFiles.layer.pipe(
    Layer.provide(ServerConfig.layerTest(home, `${home}/.t3`)),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, home),
        Layer.succeed(HostProcess.Environment, {}),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );

const syncing = { syncAgentFiles: true };

const makeRemote = (descriptor: ExecutionEnvironmentDescriptor) =>
  Effect.gen(function* () {
    const disk = yield* makeDisk("t3-agent-files-remote-");
    const files = yield* layerFiles(disk.home).pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.build,
    );
    const peer = yield* servePeer(
      descriptor,
      Layer.empty,
      AgentFilesHttp.layer.pipe(Layer.provide(Layer.succeedContext(files))),
    );
    yield* peer.settings.updateSettings(syncing);
    return {
      ...disk,
      peer,
      settings: peer.settings,
      files: Context.get(files, AgentFiles.AgentFiles),
    };
  });

const makeLocal = Effect.fnUntraced(function* (
  policy?: Parameters<typeof ServerSettings.layerTest>[1],
) {
  const disk = yield* makeDisk("t3-agent-files-local-");
  const settings = ServerSettings.layerTest(syncing, policy);
  const context = yield* AgentFileSync.layer.pipe(
    Layer.provide(ProviderRegistry.layerEmpty),
    Layer.provideMerge(layerFiles(disk.home)),
    Layer.provideMerge(layerLinkingEnvironment(laptop, undefined, undefined, settings)),
    Layer.provide(FetchHttpClient.layer),
    Layer.build,
  );
  return {
    ...disk,
    links: Context.get(context, PeerLinks.PeerLinks),
    files: Context.get(context, AgentFiles.AgentFiles),
    sync: Context.get(context, AgentFileSync.AgentFileSync),
  };
});

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { linkAgentFiles: true });

const makePair = (
  access: AuthMcpClientAccess = "full-access",
  policy?: Parameters<typeof ServerSettings.layerTest>[1],
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const remote = yield* makeRemote(box);
    const local = yield* makeLocal(policy);
    yield* linkTo(local.links, remote.peer, access);
    return { local, remote };
  });

const statusOf = (local: Effect.Success<ReturnType<typeof makeLocal>>) =>
  local.sync.list.pipe(Effect.map(({ peers }) => peers.map(({ status }) => status)));

const layerNetwork = Layer.mergeAll(
  NodeHttpServer.layerTest,
  FetchHttpClient.layer,
  NodeServices.layer,
);

it.effect("gives both machines the same instructions and skills over one link", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    const image = [0, 255, 13, 10, 7];
    yield* local.write(".claude/CLAUDE.md", "from the laptop\n");
    yield* local.write(".claude/skills/ship/SKILL.md", "ship it\n");
    yield* local.write(".claude/skills/ship/assets/logo.bin", Uint8Array.from(image));
    yield* local.write(".claude/skills/ship/node_modules/dep/index.js", "skipped");
    yield* local.write(".codex/skills/.system/SKILL.md", "bundled");
    yield* remote.write(".codex/AGENTS.md", "from the box\n");
    yield* remote.write(".agents/skills/review/SKILL.md", "review it\n");

    yield* local.sync.syncNow;

    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("from the laptop\n");
    expect(yield* remote.read(".claude/skills/ship/SKILL.md")).toBe("ship it\n");
    const fs = yield* FileSystem.FileSystem;
    expect([...(yield* fs.readFile(remote.at(".claude/skills/ship/assets/logo.bin")))]).toEqual(
      image,
    );
    expect(yield* remote.read(".claude/skills/ship/node_modules/dep/index.js")).toBeNull();
    expect(yield* remote.read(".codex/skills/.system/SKILL.md")).toBeNull();
    expect(yield* local.read(".codex/AGENTS.md")).toBe("from the box\n");
    expect(yield* local.read(".agents/skills/review/SKILL.md")).toBe("review it\n");
    expect(yield* statusOf(local)).toEqual(["synced"]);

    yield* remote.write(".claude/skills/ship/SKILL.md", "ship it faster\n");
    yield* remote.remove(".claude/skills/ship/assets/logo.bin");
    yield* local.sync.syncNow;
    expect(yield* local.read(".claude/skills/ship/SKILL.md")).toBe("ship it faster\n");
    expect(yield* local.read(".claude/skills/ship/assets/logo.bin")).toBeNull();
    expect(yield* local.read(".claude/skills/ship/node_modules/dep/index.js")).toBe("skipped");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("keeps the newest edit and can bring back the one it replaced", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    yield* local.write(".claude/CLAUDE.md", "older\n");
    yield* remote.write(".claude/CLAUDE.md", "newer\n");
    yield* local.sync.syncNow;
    expect(yield* local.read(".claude/CLAUDE.md")).toBe("newer\n");

    yield* TestClock.adjust(Duration.minutes(1));
    yield* local.files.restore({ id: "instructions/claude" });
    expect(yield* local.read(".claude/CLAUDE.md")).toBe("older\n");
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("older\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("treats the same text with Windows line endings as unchanged", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    yield* remote.write(".claude/CLAUDE.md", "one\ntwo\n");
    yield* local.write(".claude/CLAUDE.md", "one\r\ntwo\r\n");
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("one\ntwo\n");
    expect(yield* local.read(".claude/CLAUDE.md")).toBe("one\r\ntwo\r\n");
    yield* local.write(".claude/CLAUDE.md", "one\r\ntwo\r\nthree\r\n");
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("one\ntwo\nthree\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("removes a deleted skill everywhere, but never spreads a wiped agent folder", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    yield* local.write(".claude/CLAUDE.md", "rules\n");
    yield* local.write(".claude/skills/ship/SKILL.md", "ship\n");
    yield* local.write(".claude/skills/review/SKILL.md", "review\n");
    yield* local.sync.syncNow;

    yield* remote.remove(".claude/skills/review");
    yield* local.sync.syncNow;
    expect(yield* local.read(".claude/skills/review/SKILL.md")).toBeNull();
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/skills/review/SKILL.md")).toBeNull();
    expect(
      (yield* local.files.entries).find(({ id }) => id === "skills/claude/review"),
    ).toMatchObject({ exists: false, hasPrevious: true });

    yield* remote.remove(".claude");
    yield* local.sync.syncNow;
    expect(yield* local.read(".claude/CLAUDE.md")).toBe("rules\n");
    expect(yield* local.read(".claude/skills/ship/SKILL.md")).toBe("ship\n");
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("rules\n");
    expect(yield* remote.read(".claude/skills/ship/SKILL.md")).toBe("ship\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("writes through a linked instruction file and skill folder", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    const fs = yield* FileSystem.FileSystem;
    yield* local.write("dotfiles/claude.md", "old\n");
    yield* local.write("dotfiles/ship/SKILL.md", "old\n");
    yield* fs.makeDirectory(local.at(".claude/skills"), { recursive: true });
    yield* fs.symlink(local.at("dotfiles/claude.md"), local.at(".claude/CLAUDE.md"));
    yield* fs.symlink(local.at("dotfiles/ship"), local.at(".claude/skills/ship"));
    yield* remote.write(".claude/CLAUDE.md", "new\n");
    yield* remote.write(".claude/skills/ship/SKILL.md", "new\n");
    yield* local.sync.syncNow;
    expect(yield* local.read("dotfiles/claude.md")).toBe("new\n");
    expect(yield* local.read("dotfiles/ship/SKILL.md")).toBe("new\n");
    expect(yield* fs.readLink(local.at(".claude/CLAUDE.md"))).toContain("claude.md");

    yield* fs.rename(local.at("dotfiles"), local.at("moved"));
    yield* TestClock.adjust(Duration.minutes(1));
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("new\n");
    expect(yield* remote.read(".claude/skills/ship/SKILL.md")).toBe("new\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("does not pass on a skill it could only half write", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    yield* local.write(".claude/skills/ship/SKILL.md", "one\n");
    yield* local.sync.syncNow;
    yield* local.write(".claude/skills/ship/steps/node_modules/dep.js", "in the way");
    yield* remote.write(".claude/skills/ship/SKILL.md", "two\n");
    yield* remote.write(".claude/skills/ship/steps", "steps\n");

    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["incomplete"]);
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/skills/ship/steps")).toBe("steps\n");

    yield* local.remove(".claude/skills/ship/steps");
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["synced"]);
    expect(yield* local.read(".claude/skills/ship/steps")).toBe("steps\n");
    expect(yield* remote.read(".claude/skills/ship/SKILL.md")).toBe("two\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("keeps a link inside a skill when a file arrives with its name", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    const fs = yield* FileSystem.FileSystem;
    yield* local.write(".claude/skills/ship/SKILL.md", "one\n");
    yield* local.write("private/notes.md", "mine\n");
    yield* fs.symlink(local.at("private"), local.at(".claude/skills/ship/notes"));
    yield* local.sync.syncNow;
    yield* remote.write(".claude/skills/ship/SKILL.md", "two\n");
    yield* remote.write(".claude/skills/ship/notes/notes.md", "theirs\n");
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["incomplete"]);
    expect(yield* fs.readLink(local.at(".claude/skills/ship/notes"))).toContain("private");
    expect(yield* local.read("private/notes.md")).toBe("mine\n");
    expect(yield* local.read(".claude/skills/ship/SKILL.md")).toBe("one\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("sends nothing when the organization does not allow full access", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair("full-access", {
      organization: "Acme",
      lockedSettings: [],
      limits: { maxRuntimeMode: "approval-required" },
    });
    yield* local.write(".claude/CLAUDE.md", "rules\n");
    yield* local.sync.syncNow;
    expect(yield* remote.read(".claude/CLAUDE.md")).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("copies an asset byte for byte and leaves environment files behind", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    const fs = yield* FileSystem.FileSystem;
    const asset = Uint8Array.from([37, 80, 68, 70, 13, 10, 200, 13, 10, 255]);
    yield* local.write(".claude/skills/ship/SKILL.md", "one\n");
    yield* local.write(".claude/skills/ship/guide.pdf", asset);
    yield* local.write(".claude/skills/ship/.env.production", "TOKEN=1\n");
    yield* local.sync.syncNow;
    const copied = yield* fs.readFile(remote.at(".claude/skills/ship/guide.pdf"));
    expect([...copied]).toEqual([...asset]);
    expect(yield* remote.read(".claude/skills/ship/.env.production")).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("says why a machine is not synced, and catches up once it can", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair();
    yield* local.write(".claude/CLAUDE.md", "rules\n");
    yield* remote.settings.updateSettings({ syncAgentFiles: false });
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["off_there"]);
    expect(yield* remote.read(".claude/CLAUDE.md")).toBeNull();

    yield* Ref.set(remote.peer.descriptor, descriptorOf("environment-box", "Box"));
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["needs_update"]);

    yield* Ref.set(remote.peer.descriptor, box);
    yield* remote.settings.updateSettings({ syncAgentFiles: true });
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["synced"]);
    expect(yield* remote.read(".claude/CLAUDE.md")).toBe("rules\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("takes files only over a full-access link, and only inside the skill they name", () =>
  Effect.gen(function* () {
    const { local, remote } = yield* makePair("auto");
    yield* remote.write(".claude/CLAUDE.md", "private\n");
    yield* local.sync.syncNow;
    expect(yield* statusOf(local)).toEqual(["needs_full_access"]);

    const http = yield* HttpClient.HttpClient;
    const send = Effect.fnUntraced(function* (token: string | null, body?: unknown) {
      const url = `${remote.peer.url}${body === undefined ? PEER_LINK_AGENT_FILES_ROUTE : PEER_LINK_AGENT_FILE_ROUTE}`;
      const request =
        body === undefined
          ? HttpClientRequest.get(url)
          : HttpClientRequest.put(url).pipe(HttpClientRequest.bodyJsonUnsafe(body));
      return (yield* http.execute(
        token === null
          ? request
          : request.pipe(HttpClientRequest.setHeader("authorization", `Bearer ${token}`)),
      )).status;
    });
    const limited = (yield* local.links.resolve(box.environmentId)).token;
    expect(yield* send(null)).toBe(401);
    expect(yield* send(limited)).toBe(403);

    yield* linkTo(local.links, remote.peer, "full-access");
    const full = (yield* local.links.resolve(box.environmentId)).token;
    expect(yield* send(full)).toBe(200);
    const offer = (path: string, id = "skills/claude/ship") => ({
      ...AgentFiles.versionOf(id, [{ path, bytes: new TextEncoder().encode("x") }], START * 2),
      files: [{ path, data: "eA==" }],
    });
    for (const path of [
      "../../../escaped",
      "/escaped",
      "a\\..\\escaped",
      "C:/escaped",
      ".git/hooks/x",
    ])
      expect(yield* send(full, offer(path))).toBe(400);
    expect(yield* send(full, offer("SKILL.md", "skills/claude/.."))).toBe(400);
    expect(yield* send(full, { ...offer("SKILL.md"), hash: "wrong" })).toBe(400);
    expect(yield* remote.read("escaped")).toBeNull();
    expect(yield* send(full, offer("SKILL.md"))).toBe(200);
    expect(yield* remote.read(".claude/skills/ship/SKILL.md")).toBe("x");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);

it.effect("does not save an editor draft over a version it never showed", () =>
  Effect.gen(function* () {
    const { local } = yield* makePair();
    const id = "instructions/claude";
    expect(yield* local.files.read({ id })).toEqual({ contents: "", revision: null });
    expect(yield* local.files.write({ id, contents: "first\n", revision: null })).toMatchObject({
      status: "saved",
    });
    const shown = yield* local.files.read({ id });
    yield* local.write(".claude/CLAUDE.md", "changed elsewhere\n");
    expect(yield* local.files.write({ id, contents: "draft\n", revision: shown.revision })).toEqual(
      { status: "changed" },
    );
    expect(yield* local.read(".claude/CLAUDE.md")).toBe("changed elsewhere\n");
  }).pipe(Effect.scoped, Effect.provide(layerNetwork)),
);
