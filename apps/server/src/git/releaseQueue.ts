import {
  GitCommandError,
  VcsReleaseQueue,
  VcsReleaseProof,
  type ThreadId,
  type VcsReleaseQueueInput,
  type VcsReleaseQueueResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import type { GitVcsDriver, ExecuteGitInput } from "../vcs/GitVcsDriver.ts";

export const WorktreeActivity = Context.Reference<{
  readonly isWorking: (
    worktree: string,
    threadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly homeOf: (threadId: ThreadId) => Effect.Effect<string | null, ProjectionStoreV2Error>;
}>("t3/git/releaseQueue/WorktreeActivity", {
  defaultValue: () => ({
    isWorking: () => Effect.succeed(true),
    homeOf: () => Effect.succeed(null),
  }),
});

const decodeProof = Schema.decodeEffect(Schema.fromJsonString(VcsReleaseProof));
const QUEUE = "refs/l4code/release-queue";
const format = Schema.fromJsonString(VcsReleaseQueue);
const identity = {
  GIT_AUTHOR_NAME: "l4code",
  GIT_AUTHOR_EMAIL: "release@l4code.local",
  GIT_COMMITTER_NAME: "l4code",
  GIT_COMMITTER_EMAIL: "release@l4code.local",
};
const failure = (cwd: string, detail: string) =>
  new GitCommandError({ operation: "ReleaseQueue", cwd, command: "git", detail });

function commands(git: GitVcsDriver["Service"], cwd: string) {
  return (
    args: string[],
    options: Partial<Pick<ExecuteGitInput, "stdin" | "env" | "maxOutputBytes">> = {},
  ) =>
    git
      .execute({ cwd, operation: "ReleaseQueue", args, ...options })
      .pipe(Effect.map((result) => result.stdout));
}

type StagedFix = VcsReleaseQueue["staged"][number];

const destination = (name: string, branch: string | null) =>
  (name === branch ? "refs/heads/" : "refs/remotes/") + name;

const isAncestor = (run: ReturnType<typeof commands>, ancestor: string, commit: string) =>
  run(["merge-base", "--is-ancestor", ancestor, commit]).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
const changedFiles = (run: ReturnType<typeof commands>, from: string, to: string) =>
  run(["diff", "--no-renames", "--name-only", "-z", from, to, "--"]).pipe(
    Effect.map((files) => files.split("\0").filter(Boolean)),
  );

const changedLines = (run: ReturnType<typeof commands>, from: string, to: string) =>
  run(
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--full-index",
      "-U0",
      from,
      to,
      "--",
    ],
    { maxOutputBytes: 64 * 1024 * 1024 },
  ).pipe(
    Effect.map((diff) => {
      const lines = new Set<string>();
      for (const section of diff.split(/^diff --git /m).slice(1)) {
        const [file = "", ...rest] = section.split("\n");
        const hunks = rest.slice(rest.findIndex((line) => line.startsWith("@@")));
        const changed = rest.some((line) => line.startsWith("@@"))
          ? hunks.filter((line) => /^[+-].*[\p{L}\p{N}]/u.test(line))
          : [];
        const binary = rest.some((line) => line.startsWith("Binary files "))
          ? "+" + (rest.find((line) => line.startsWith("index "))?.split(/[. ]+/)[2] ?? "")
          : "";
        for (const line of changed.length ? changed : [binary])
          lines.add(file + "\0" + line.trimEnd());
      }
      return lines;
    }),
  );

type QueueCache = Map<string, { signature: string; lock?: string; queue: VcsReleaseQueue }>;

const readReleaseQueue = Effect.fn("ReleaseQueue.read")(function* (
  git: GitVcsDriver["Service"],
  cwd: string,
  cache?: QueueCache,
  targetRef?: string,
) {
  const run: ReturnType<typeof commands> = (args, options) =>
    commands(git, cwd)(["--git-dir", cwd, ...args], options);
  const cached = cache?.get(cwd);
  const signature = yield* run([
    "for-each-ref",
    "--format=%(objectname)%09%(refname)",
    QUEUE,
    ...(targetRef ? [targetRef] : []),
    ...(cached?.lock ? ["refs/l4code/receipts/" + cached.lock, "refs/notes/l4code/releases"] : []),
  ]);
  const object = (refName: string) =>
    signature
      .split("\n")
      .find((ref) => ref.endsWith("\t" + refName))
      ?.split("\t")[0];
  const revision = object(QUEUE);
  const empty: VcsReleaseQueue = { staged: [], current: null, history: [] };
  if (!revision) {
    cache?.delete(cwd);
    return { revision: null, queue: empty };
  }
  if (cached?.signature === signature) return { revision, queue: cached.queue };
  const json = yield* run(["show", "-s", "--format=%B", revision]);
  const queue = yield* Schema.decodeEffect(format)(json).pipe(
    Effect.mapError(() => failure(cwd, "Invalid release queue.")),
  );
  const current = queue.current;
  const reconciled = current ? yield* reconcileReceipt(run, queue, current) : queue;
  const targetHead = targetRef && object(targetRef);
  const result = targetHead ? { ...reconciled, targetHead } : reconciled;
  if (cache) {
    cache.set(cwd, { signature, ...(current ? { lock: current.revision } : {}), queue: result });
    if (cache.size > 64) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  return { revision, queue: result };
});

export function makeReleaseStatusReader(git: GitVcsDriver["Service"]) {
  const cache: QueueCache = new Map();
  return (cwd: string, target: string, branch: string | null) =>
    readReleaseQueue(git, cwd, cache, destination(target, branch)).pipe(
      Effect.map(({ queue }) => queue),
    );
}

export const stagedWorktrees = Effect.fn("ReleaseQueue.stagedWorktrees")(function* (
  git: GitVcsDriver["Service"],
  cwd: string,
) {
  const commonDir = yield* git.gitCommonDir(cwd);
  if (!commonDir) return [];
  const { queue } = yield* readReleaseQueue(git, commonDir);
  return queue.staged.flatMap(({ worktree, threadId }) =>
    worktree ? [{ worktree, threadId }] : [],
  );
});

const readProof = Effect.fn("ReleaseQueue.readProof")(function* (
  run: ReturnType<typeof commands>,
  current: NonNullable<VcsReleaseQueue["current"]>,
  staged: readonly StagedFix[],
) {
  const receipt = (yield* run([
    "for-each-ref",
    "--format=%(objectname)",
    "refs/l4code/receipts/" + current.revision,
  ])).trim();
  if (!receipt || receipt === current.base || receipt === current.revision) return null;
  const proof = yield* Effect.gen(function* () {
    const args = ["notes", "--ref=l4code/releases"];
    const object = (yield* run([...args, "list", current.revision])).trim();
    if (!object || Number(yield* run(["cat-file", "-s", object])) > 16_384) return null;
    const decoded = yield* decodeProof(yield* run(["cat-file", "blob", object]));
    return decoded.result === receipt ? decoded : null;
  }).pipe(Effect.orElseSucceed(() => null));
  if (!proof) return null;
  const hasLanded = Effect.fn("ReleaseQueue.hasLanded")(
    function* (fix: StagedFix) {
      const commit = proof.landed?.[fix.revision];
      if (!commit || !(yield* isAncestor(run, commit, receipt))) return false;
      if (yield* isAncestor(run, commit, current.base)) return false;
      const changed = [...(yield* changedLines(run, fix.base, fix.revision))];
      const added = changed.filter((line) => line.includes("\0+"));
      const work = added.length ? added : changed;
      const carried = yield* changedLines(run, commit + "^", commit);
      if (!work.some((line) => carried.has(line))) return false;
      const landed = yield* changedLines(run, current.base, receipt);
      const found = work.filter((line) => carried.has(line) || landed.has(line));
      return found.length * 2 >= work.length;
    },
    Effect.orElseSucceed(() => false),
  );
  const held = [...(proof.held ?? [])];
  if (current.mode === "ship")
    for (const fix of staged)
      if (
        fix.mark &&
        current.revisions.includes(fix.revision) &&
        !held.includes(fix.revision) &&
        !(yield* hasLanded(fix))
      )
        held.push(fix.revision);
  const shipped = current.revisions.filter((revision) => !held.includes(revision));
  if (
    shipped.length === 0 ||
    held.some((revision) => !current.revisions.includes(revision)) ||
    (shipped.length > 1 && shipped.includes(receipt))
  )
    return null;
  const valid = yield* Effect.gen(function* () {
    if ((yield* run(["cat-file", "-t", receipt])).trim() !== "commit") return false;
    const base = (yield* run(["merge-base", current.base, receipt])).trim();
    if (base !== current.base) return false;
    const [before, after] = (yield* run([
      "rev-parse",
      current.base + "^{tree}",
      receipt + "^{tree}",
    ]))
      .trim()
      .split("\n");
    if (!after || after === before) return false;
    for (const revision of held) if (yield* isAncestor(run, revision, receipt)) return false;
    if (current.mode === "ship" && current.targetRef) {
      const tip = (yield* run([
        "rev-parse",
        "--verify",
        "--end-of-options",
        current.targetRef + "^{commit}",
      ])).trim();
      if ((yield* run(["merge-base", receipt, tip])).trim() !== receipt) return false;
    }
    return true;
  }).pipe(Effect.orElseSucceed(() => false));
  return valid ? { proof, shipped } : null;
});

const reconcileReceipt = Effect.fn("ReleaseQueue.reconcileReceipt")(function* (
  run: ReturnType<typeof commands>,
  queue: VcsReleaseQueue,
  current: NonNullable<VcsReleaseQueue["current"]>,
) {
  const read = yield* readProof(run, current, queue.staged);
  if (!read) return queue;
  const { proof: evidence, shipped } = read;
  const receipt = evidence.result;
  if (current.preview) {
    const preview = queue.history.find(
      (item) => item.mode === "preview" && item.revision === current.preview,
    );
    if (!preview?.result) return queue;
    if (preview.result !== receipt) {
      const [expected, actual] = (yield* run([
        "rev-parse",
        preview.result + "^{tree}",
        receipt + "^{tree}",
      ]))
        .trim()
        .split("\n");
      if (!actual || actual !== expected) return queue;
    }
  }
  return {
    staged:
      current.mode === "ship"
        ? queue.staged
            .filter((fix) => !shipped.includes(fix.revision))
            .map((fix) => ({
              ...fix,
              dependencies: fix.dependencies?.filter((id) => !shipped.includes(id)) ?? [],
            }))
        : queue.staged,
    current: null,
    history: [
      { ...current, revisions: shipped, result: receipt, proof: evidence },
      ...queue.history,
    ].slice(0, 12),
  };
});

const seedIndex = Effect.fn("ReleaseQueue.seedIndex")(function* (
  run: ReturnType<typeof commands>,
  fs: FileSystem.FileSystem,
  head: string,
  env: { GIT_INDEX_FILE: string },
) {
  const source = (yield* run([
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ])).trim();
  const { mtime } = yield* fs.stat(source);
  const at = Option.match(mtime, {
    onNone: () => 0,
    onSome: (time) => Math.floor((time.getTime() - 1) / 1000),
  });
  if (at <= 0) return false;
  yield* fs.copyFile(source, env.GIT_INDEX_FILE);
  yield* fs.utimes(env.GIT_INDEX_FILE, at, at);
  yield* run(["read-tree", "--reset", head], { env });
  return true;
});

const snapshotCheckout = Effect.fn("ReleaseQueue.snapshotCheckout")(function* (
  git: GitVcsDriver["Service"],
  fs: FileSystem.FileSystem,
  cwd: string,
  main: string,
) {
  const run = commands(git, cwd);
  const head = (yield* run(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  const base = (yield* run(["merge-base", main, head])).trim();
  if ((yield* run(["ls-files", "-u", "-z"])).length)
    return yield* failure(cwd, "Resolve conflicts before staging.");
  const dir = yield* fs
    .makeTempDirectoryScoped({ prefix: "l4-release-" })
    .pipe(Effect.mapError(() => failure(cwd, "Could not create an isolated index.")));
  const env = { GIT_INDEX_FILE: dir + "/index" };
  const seeded = yield* seedIndex(run, fs, head, env).pipe(Effect.orElseSucceed(() => false));
  if (!seeded) {
    yield* fs.remove(env.GIT_INDEX_FILE, { force: true }).pipe(Effect.ignore);
    yield* run(["read-tree", head], { env });
  }
  yield* run(["-c", "core.fsmonitor=false", "add", "-A", "--", ":/"], { env });
  const tree = (yield* run(["write-tree"], { env })).trim();
  const files = yield* changedFiles(run, base, tree);
  return { head, base, tree, files, env };
});

const placeChange = Effect.fn("ReleaseQueue.placeChange")(function* (
  run: ReturnType<typeof commands>,
  fail: (detail: string) => Effect.Effect<never, GitCommandError>,
  others: readonly StagedFix[],
  change: StagedFix,
  chosen: string,
  selected: ReadonlySet<string>,
  current: VcsReleaseQueue["current"],
) {
  const { head, base, revision: pinned } = change;
  const ancestors = new Set(
    others.length && head !== base
      ? (yield* run(["rev-list", base + ".." + head])).trim().split("\n")
      : [],
  );
  const dependencies: string[] = [];
  const downstream = new Set<string>();
  const fullHead =
    others.length > 0 &&
    head !== base &&
    chosen === (yield* run(["rev-parse", head + "^{tree}"])).trim();
  for (const item of others) {
    let earlier = ancestors.has(item.revision);
    let later = false;
    if (!earlier && item.head !== head && item.head !== item.base) {
      if (ancestors.has(item.head)) {
        const [original, saved] = (yield* run([
          "rev-parse",
          item.head + "^{tree}",
          item.revision + "^{tree}",
        ]))
          .trim()
          .split("\n");
        earlier = original === saved;
      } else if (fullHead) {
        const parents = (yield* run(["rev-list", item.base + ".." + item.head])).trim().split("\n");
        later = parents.includes(head);
      }
    }
    if (!earlier && !later) continue;
    const changed = yield* changedFiles(run, item.base, item.revision);
    if (!changed.some((file) => selected.has(file))) continue;
    if (earlier) dependencies.push(item.revision);
    else downstream.add(item.revision);
  }
  if (current?.revisions.some((id) => downstream.has(id))) {
    return yield* fail("A release already includes a change that depends on this one.");
  }
  const ordered = others.map((item) =>
    downstream.has(item.revision)
      ? { ...item, dependencies: [...(item.dependencies ?? []), pinned] }
      : item,
  );
  const index = ordered.findIndex((item) => downstream.has(item.revision));
  ordered.splice(index < 0 ? ordered.length : index, 0, { ...change, dependencies });
  return ordered;
});

export const changeReleaseQueue = Effect.fn("ReleaseQueue.change")(function* (
  git: GitVcsDriver["Service"],
  fs: FileSystem.FileSystem,
  path: Path.Path,
  activity: (typeof WorktreeActivity)["Service"],
  input: VcsReleaseQueueInput,
) {
  const { cwd, action } = input;
  const run = commands(git, cwd);
  const fail = (detail: string) => Effect.fail(failure(cwd, detail));
  const { revision, queue } = yield* readReleaseQueue(git, (yield* git.gitCommonDir(cwd)) ?? cwd);
  const { staged, current, history } = queue;
  const commit = (tree: string, parents: string[], message: string) =>
    run(["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], {
      stdin: message + "\n",
      env: identity,
    }).pipe(Effect.map((s) => s.trim()));
  const persist = Effect.fn("ReleaseQueue.persist")(function* (
    next: VcsReleaseQueue,
    ...pins: (string | undefined)[]
  ) {
    const tree = (yield* run(["mktree"], { stdin: "" })).trim();
    const parents = [...new Set([revision, ...pins])].filter((id): id is string => !!id);
    const hash = yield* commit(
      tree,
      parents,
      yield* Schema.encodeEffect(format)(next).pipe(
        Effect.mapError(() => failure(cwd, "Could not save release queue.")),
      ),
    );
    yield* run(["update-ref", QUEUE, hash, revision ?? "0".repeat(hash.length)]);
    return { queue: next, inspection: null } satisfies VcsReleaseQueueResult;
  });
  const named = (id: string) => (fix: StagedFix) => fix.revision === id || fix.mark === id;
  const branchOf = (worktree: string) =>
    commands(
      git,
      worktree,
    )(["rev-parse", "--abbrev-ref", "HEAD"]).pipe(Effect.map((name) => name.trim()));
  const isUnchanged = Effect.fn("ReleaseQueue.isUnchanged")(
    function* (fix: StagedFix, worktree: string) {
      if (!fix.mark || fix.branch !== (yield* branchOf(worktree))) return false;
      return yield* isAncestor(commands(git, worktree), fix.mark + "^", "HEAD");
    },
    Effect.orElseSucceed(() => false),
  );
  const captureMark = Effect.fn("ReleaseQueue.captureMark")(function* (
    fix: StagedFix,
    worktree: string,
    queued: readonly StagedFix[],
    main: string,
  ) {
    if (!(yield* fs.exists(worktree).pipe(Effect.orElseSucceed(() => false))))
      return yield* fail("The worktree is missing.");
    const working = yield* activity
      .isWorking(worktree, fix.threadId)
      .pipe(Effect.mapError(() => failure(cwd, "Could not check whether its agent is finished.")));
    if (working) return yield* fail("Its agent is still working.");
    if (!(yield* isUnchanged(fix, worktree)))
      return yield* fail(
        "Its worktree changed since it was staged. Unstage it, then stage it again.",
      );
    const { head, base, tree, files } = yield* Effect.scoped(
      snapshotCheckout(git, fs, worktree, main),
    );
    if (!files.length) return yield* fail("No changes to merge.");
    const saved =
      fix.revision === fix.mark || fix.head !== head || fix.base !== base
        ? null
        : (yield* run(["rev-parse", fix.revision + "^{tree}"]).pipe(
            Effect.orElseSucceed(() => ""),
          )).trim();
    if (saved === tree) return queued;
    const captured = yield* commit(tree, [base], fix.title + "\n\nThread " + fix.threadId);
    const others = queued
      .filter((item) => item.threadId !== fix.threadId)
      .map((item) => ({
        ...item,
        dependencies: item.dependencies?.filter((id) => id !== fix.revision) ?? [],
      }));
    return yield* placeChange(
      commands(git, worktree),
      fail,
      others,
      { ...fix, dependencies: [], revision: captured, head, base, count: files.length },
      tree,
      new Set(files),
      current,
    );
  });
  if (action.kind === "release") {
    if (current?.revision !== action.revision) return yield* fail("This release has changed.");
    return yield* persist({ ...queue, current: null, history: [current, ...history].slice(0, 12) });
  }
  const dependent = (revision: string) =>
    staged.find((item) => !item.worktree && item.dependencies?.includes(revision));
  if (action.kind === "unstage" || (action.kind === "stage" && action.expected)) {
    const id = action.kind === "unstage" ? action.revision : action.expected;
    const blocked = id && dependent(id);
    if (blocked) return yield* fail("Separate this dependent change first: " + blocked.title);
  }
  if (action.kind === "unstage") {
    const removed = staged.find(named(action.revision));
    if (!removed) return yield* fail("This staged change has been replaced.");
    if (current?.revisions.includes(removed.revision))
      return yield* fail("This change is in use by a release.");
    return yield* persist({
      ...queue,
      staged: staged
        .filter((fix) => fix !== removed)
        .map((fix) => ({
          ...fix,
          dependencies: fix.dependencies?.filter((id) => id !== removed.revision) ?? [],
        })),
    });
  }
  if (action.kind === "mark") {
    const previous = staged.find((fix) => fix.threadId === action.threadId);
    if (
      previous?.worktree &&
      path.relative(previous.worktree, cwd) === "" &&
      (yield* isUnchanged(previous, cwd))
    )
      return { queue, inspection: null };
    const shared = staged.find(
      (fix) => fix !== previous && fix.worktree && path.relative(fix.worktree, cwd) === "",
    );
    if (shared) return yield* fail("This worktree is already staged from: " + shared.title);
    if (previous && current?.revisions.includes(previous.revision))
      return yield* fail("This change is in use by a release.");
    const blocked = previous && dependent(previous.revision);
    if (blocked) return yield* fail("Separate this dependent change first: " + blocked.title);
    const [gitDir, commonDir, head, tree] = (yield* run([
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
      "HEAD",
      "HEAD^{tree}",
    ]))
      .trim()
      .split("\n");
    if (!head || !tree || gitDir === commonDir)
      return yield* fail("Only a thread with its own worktree can be staged whole.");
    const title = action.title.slice(0, 240);
    const branch = yield* branchOf(cwd);
    const mark = yield* commit(tree, [head], title + "\n\nThread " + action.threadId);
    return yield* persist(
      {
        ...queue,
        staged: [
          ...staged.filter((fix) => fix.threadId !== action.threadId),
          {
            dependencies: [],
            threadId: action.threadId,
            title,
            revision: mark,
            mark,
            head,
            base: head,
            count: 1,
            worktree: cwd,
            branch,
          },
        ],
      },
      mark,
    );
  }
  if (action.kind === "prepare") {
    if (current) return yield* fail("A release is already in progress.");
    if (action.part && action.part.index >= action.part.total)
      return yield* fail("Invalid repository order.");
    if (
      action.revisions.length === 0 ||
      new Set(action.revisions).size !== action.revisions.length ||
      new Set(action.revisions.map((id) => staged.find(named(id)))).size !==
        action.revisions.length ||
      action.revisions.some((id) => !staged.some(named(id)))
    )
      return yield* fail("The selected changes have moved. Refresh the queue.");
    if (action.mode === "preview" && !action.target?.trim())
      return yield* fail("Select an isolated preview target.");
    yield* git.fetchProjectReleaseRefs(cwd);
  }
  const status = yield* git.projectReleaseStatus({ cwd });
  if (!status.targetRef) return yield* fail("No release branch found.");
  const resolve = (ref: string) =>
    run(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).pipe(
      Effect.map((s) => s.trim()),
    );
  const targetRef = destination(status.targetRef, status.branch);
  const main = yield* resolve(targetRef);
  if (action.kind === "prepare") {
    let queued = staged;
    const isChosen = (fix: StagedFix) => action.revisions.some((id) => named(id)(fix));
    for (const fix of staged) {
      if (!fix.worktree) continue;
      const captured = captureMark(fix, fix.worktree, queued, main);
      queued = yield* isChosen(fix)
        ? captured.pipe(Effect.mapError((error) => failure(cwd, fix.title + ": " + error.detail)))
        : captured.pipe(Effect.orElseSucceed(() => queued));
    }
    const chosen = new Set(staged.filter(isChosen).map((fix) => fix.threadId));
    const revisions = staged.some((fix) => fix.worktree)
      ? queued.filter((fix) => chosen.has(fix.threadId)).map((fix) => fix.revision)
      : action.revisions;
    for (const id of revisions) {
      const fix = queued.find((item) => item.revision === id);
      if (
        fix?.dependencies?.some(
          (dep) => revisions.indexOf(dep) < 0 || revisions.indexOf(dep) >= revisions.indexOf(id),
        )
      )
        return yield* fail("Select this change’s prerequisites first: " + fix.title);
      yield* resolve(id);
    }
    if (action.preview) {
      const preview = history.find(
        (run) => run.mode === "preview" && run.revision === action.preview,
      );
      if (
        action.mode !== "ship" ||
        !preview?.result ||
        (preview.targetRef && preview.targetRef !== targetRef) ||
        preview.part?.index !== action.part?.index ||
        preview.part?.total !== action.part?.total ||
        (yield* readProof(
          run,
          { ...preview, revisions: [...preview.revisions, ...(preview.proof?.held ?? [])] },
          staged,
        ))?.proof.result !== preview.result ||
        preview.base !== main ||
        preview.revisions.length !== revisions.length ||
        !preview.revisions.every((sha, i) => sha === revisions[i])
      ) {
        return yield* fail(
          "The preview has changed. Preview the current selection and base again.",
        );
      }
    }
    const tree = (yield* run(["rev-parse", main + "^{tree}"])).trim();
    const batch = yield* commit(
      tree,
      [main, ...revisions],
      action.mode + " " + action.threadId + "\n\nQueue " + revision,
    );
    return yield* persist(
      {
        ...queue,
        staged: queued,
        current: {
          threadId: action.threadId,
          ...(action.owner ? { owner: action.owner } : {}),
          mode: action.mode,
          ...(action.mergeOnly ? { mergeOnly: true } : {}),
          targetRef,
          ...(action.part ? { part: action.part } : {}),
          ...(action.preview ? { preview: action.preview } : {}),
          revisions,
          base: main,
          revision: batch,
          target: action.target ?? "",
          result: null,
        },
      },
      batch,
      ...queued.flatMap((fix) => (fix.worktree ? [fix.revision, fix.head] : [])),
    );
  }
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const snapshot = yield* snapshotCheckout(git, fs, cwd, main);
      const { head, base, tree, files, env } = snapshot;
      if (action.kind === "inspect") return { queue, inspection: { head, tree, base, files } };
      const previous = staged.find((fix) => fix.threadId === action.threadId)?.revision ?? null;
      if (
        previous !== action.expected ||
        head !== action.head ||
        tree !== action.tree ||
        base !== action.base
      )
        return yield* fail("This change has moved. Inspect it again.");
      if (previous && current?.revisions.includes(previous))
        return yield* fail("This change is in use by a release.");
      const selected = new Set(action.files);
      if (!selected.size || files.filter((file) => selected.has(file)).length !== selected.size)
        return yield* fail("Select files from this change.");
      yield* run(["read-tree", base], { env });
      yield* run(
        [
          "--literal-pathspecs",
          "restore",
          "--source=" + tree,
          "--staged",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        { env, stdin: [...selected].join("\0") + "\0" },
      );
      const chosen = (yield* run(["write-tree"], { env })).trim();
      const title = action.title.slice(0, 240);
      const pinned = yield* commit(chosen, [base], title + "\n\nThread " + action.threadId);
      const ordered = yield* placeChange(
        run,
        fail,
        staged.filter((item) => item.threadId !== action.threadId),
        { threadId: action.threadId, title, revision: pinned, head, base, count: selected.size },
        chosen,
        selected,
        current,
      );
      return yield* persist(
        { ...queue, staged: ordered },
        pinned,
        head === base ? undefined : head,
      );
    }),
  );
});
