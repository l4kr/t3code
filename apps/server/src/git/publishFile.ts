import {
  GitCommandError,
  type VcsPublishFileInput,
  type VcsPublishFileResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type { ExecuteGitInput, GitVcsDriver } from "../vcs/GitVcsDriver.ts";

const operation = "PublishFile";

export const publishFile = Effect.fn("PublishFile.publish")(function* (
  git: GitVcsDriver["Service"],
  fs: FileSystem.FileSystem,
  input: VcsPublishFileInput,
) {
  const { cwd, relativePath: path } = input;
  const fail = (detail: string) => new GitCommandError({ operation, cwd, command: "git", detail });
  const run = (args: string[], options: Partial<ExecuteGitInput> = {}) =>
    git
      .execute({ cwd, operation, args, ...options })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const fastForward = (commit: string) =>
    git
      .execute({
        cwd,
        operation,
        args: ["merge", "--ff-only", "--quiet", commit],
        allowNonZeroExit: true,
        timeoutMs: null,
      })
      .pipe(Effect.map((result) => result.exitCode === 0));
  const hash = (text: string, write: boolean) =>
    run(["hash-object", ...(write ? ["-w"] : []), "--path=" + path, "--stdin"], { stdin: text });
  const entry = Effect.fnUntraced(function* (commit: string) {
    const [mode, type, oid] = (yield* run(["ls-tree", "--", commit, path])).split(/\s+/);
    return mode && type && oid ? { mode, type, oid } : null;
  });

  const remote = yield* git.resolvePrimaryRemoteName(cwd);
  yield* git.fetchRemote({ cwd, remoteName: remote });
  const branch = (yield* git.resolveDefaultBranchName(cwd, remote)) ?? "main";
  const base = yield* run(["rev-parse", "--verify", `refs/remotes/${remote}/${branch}^{commit}`]);
  const onBranch = (yield* git.readCurrentBranch(cwd)) === branch;
  if (onBranch) yield* fastForward(base);

  const changed = { status: "source-changed" } satisfies VcsPublishFileResult;
  const original = yield* hash(input.original, false);
  const sourceUnchanged = run(["hash-object", "--", path]).pipe(
    Effect.map((onDisk) => onDisk === original),
  );
  if (!(yield* sourceUnchanged)) return changed;
  const upstream = yield* entry(base);
  if (upstream?.oid !== original && upstream?.oid !== (yield* entry("HEAD"))?.oid) return changed;
  if (upstream && (upstream.type !== "blob" || !upstream.mode.startsWith("100")))
    return yield* fail("Only regular files can be published.");

  const blob = yield* hash(input.contents, true);
  const commit =
    blob === upstream?.oid
      ? base
      : yield* Effect.scoped(
          Effect.gen(function* () {
            const directory = yield* fs
              .makeTempDirectoryScoped({ prefix: "l4-publish-" })
              .pipe(Effect.mapError(() => fail("Could not create an isolated index.")));
            const env = { GIT_INDEX_FILE: directory + "/index" };
            yield* run(["read-tree", base], { env });
            yield* run(
              ["update-index", "--add", "--cacheinfo", upstream?.mode ?? "100644", blob, path],
              { env },
            );
            const tree = yield* run(["write-tree"], { env });
            return yield* run(["commit-tree", tree, "-p", base, "-m", "Update " + path]);
          }),
        );
  if (commit !== base)
    yield* run(["push", "--", remote, `${commit}:refs/heads/${branch}`], {
      timeoutMs: null,
      pushes: true,
    });

  const checkoutUpdated = yield* Effect.gen(function* () {
    if (!onBranch || (yield* git.readCurrentBranch(cwd)) !== branch) return false;
    if ((yield* run(["rev-parse", "HEAD"])) !== base || !(yield* sourceUnchanged)) return false;
    const indexClean = yield* git
      .execute({
        cwd,
        operation,
        args: ["diff", "--cached", "--quiet", "--", path],
        allowNonZeroExit: true,
      })
      .pipe(Effect.map((result) => result.exitCode === 0));
    if (!indexClean) return false;
    yield* run(["--literal-pathspecs", "checkout", "--quiet", commit, "--", path]);
    return yield* fastForward(commit);
  }).pipe(Effect.orElseSucceed(() => false));
  return { status: "published", commit, branch, checkoutUpdated } satisfies VcsPublishFileResult;
});
