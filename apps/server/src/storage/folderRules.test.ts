import type { StorageFolderRule } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  folderRuleBlockedReason,
  isSpaceLow,
  makePathKeys,
  makeProtections,
  planFolderRule,
  type FolderRuleItem,
  type PathKeys,
  type ProtectedReason,
} from "./folderRules.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const GB = 1024 ** 3;

const rule = (overrides: Partial<StorageFolderRule>): StorageFolderRule => ({
  id: "rule-1",
  path: "/home/me/Downloads",
  action: "expire",
  days: 14,
  maxBytes: null,
  onlyWhenLow: false,
  ...overrides,
});

const item = (name: string, daysOld: number, bytes = GB, extra: Partial<FolderRuleItem> = {}) => ({
  path: `/home/me/Downloads/${name}`,
  bytes,
  items: 1,
  modifiedAt: NOW - daysOld * DAY,
  symlink: false,
  otherDevice: false,
  qualified: false,
  ...extra,
});

const PROTECTED = {
  home: "/home/me",
  t3Base: "/home/me/.t3",
  t3State: "/home/me/.t3/userdata",
  projectRoots: ["/home/me/Downloads/project"],
  activeWorktrees: ["/home/me/Downloads/scratch/active"],
  threadWorktrees: ["/home/me/Downloads/scratch/active"],
  keepRules: ["/home/me/Downloads/keep"],
  processCwds: ["/home/me/Downloads/running/sub"],
};

const withPaths = (
  body: (paths: { posix: Path.Path; keys: PathKeys; protections: ProtectedReason }) => void,
) =>
  Effect.gen(function* () {
    const posix = yield* Path.Path;
    const keys = makePathKeys(posix, false);
    body({ posix, keys, protections: makeProtections(keys, PROTECTED) });
  }).pipe(Effect.provide(Path.layer));

describe("folder rule planning", () => {
  it.effect("expires old direct children and lists every protected one it skipped", () =>
    withPaths(({ posix, protections }) => {
      const plan = planFolderRule({
        rule: rule({}),
        folderBytes: 20 * GB,
        items: [
          item("old.iso", 30),
          item("new.iso", 2),
          item("project", 30),
          item("scratch", 30),
          item("keep", 30),
          item("running", 30),
          item("link", 30, 0, { symlink: true }),
          item("usb", 30, 0, { otherDevice: true }),
        ],
        now: NOW,
        protectedReason: protections,
        spaceLow: false,
      });
      expect(plan.removals.map((removal) => [removal.path, removal.reason])).toEqual([
        ["/home/me/Downloads/old.iso", "Older than 14 days"],
      ]);
      expect(plan.skipped.map((skip) => posix.basename(skip.path)).sort()).toEqual([
        "keep",
        "link",
        "project",
        "running",
        "scratch",
        "usb",
      ]);
      expect(plan.wouldRun).toBe(true);
    }),
  );

  it.effect("caps a folder by removing the oldest unprotected children until it fits", () =>
    withPaths(({ posix, protections }) => {
      const plan = planFolderRule({
        rule: rule({ action: "cap", days: null, maxBytes: 20 * GB }),
        folderBytes: 35 * GB,
        items: [
          item("newest", 1, 10 * GB),
          item("project", 90, 10 * GB),
          item("oldest", 60, 10 * GB),
          item("middle", 30, 5 * GB),
        ],
        now: NOW,
        protectedReason: protections,
        spaceLow: false,
      });
      expect(plan.removals.map((removal) => posix.basename(removal.path))).toEqual([
        "oldest",
        "middle",
      ]);
      expect(plan.removals[0]!.reason).toBe("Over the 20.0 GB cap");
      expect(plan.skipped.map((skip) => posix.basename(skip.path))).toEqual(["project"]);
    }),
  );

  it.effect("trims only confirmed build output idle past the default week", () =>
    withPaths(({ protections }) => {
      const plan = planFolderRule({
        rule: rule({ action: "trim", days: null }),
        folderBytes: 10 * GB,
        items: [
          item("a/node_modules", 8, GB, { qualified: true }),
          item("b/dist", 30, GB, { qualified: false }),
          item("c/target", 3, GB, { qualified: true }),
          item("scratch/active/node_modules", 30, GB, { qualified: true }),
        ],
        now: NOW,
        protectedReason: protections,
        spaceLow: false,
      });
      expect(plan.removals.map((removal) => [removal.path, removal.reason])).toEqual([
        ["/home/me/Downloads/a/node_modules", "Build output idle for 7 days"],
      ]);
      expect(plan.skipped).toEqual([
        { path: "/home/me/Downloads/scratch/active/node_modules", reason: expect.any(String) },
      ]);
    }),
  );

  it.effect("plans a low-space rule but runs it only while space is low", () =>
    withPaths(({ protections }) => {
      const input = {
        rule: rule({ onlyWhenLow: true }),
        folderBytes: GB,
        items: [item("old.iso", 30)],
        now: NOW,
        protectedReason: protections,
      };
      expect(planFolderRule({ ...input, spaceLow: false }).wouldRun).toBe(false);
      const low = planFolderRule({ ...input, spaceLow: true });
      expect(low.wouldRun).toBe(true);
      expect(low.removals[0]!.reason).toBe("Older than 14 days and space is low");
      expect(isSpaceLow({ totalBytes: 100, freeBytes: 9 }, 10)).toBe(true);
      expect(isSpaceLow({ totalBytes: 100, freeBytes: 10 }, 10)).toBe(false);
    }),
  );
});

describe("folder rule validation", () => {
  const facts = {
    exists: true,
    directory: true,
    home: "/home/me",
    t3Base: "/home/me/.t3",
    projectRoots: ["/home/me/code/app"],
  };
  it.effect.each([
    ["expire", "/", "filesystem root"],
    ["cap", "/home/me", "home"],
    ["expire", "/home", "home"],
    ["expire", "/home/me/code", "project"],
    ["cap", "/home/me/code/app", "project"],
    ["expire", "/home/me/.t3", "T3 Code"],
    ["trim", "/", "filesystem root"],
  ] as const)("blocks %s on %s", ([action, path, fragment]) =>
    withPaths(({ keys }) => {
      const blocked = folderRuleBlockedReason(rule({ action, path, maxBytes: GB }), facts, keys);
      expect(blocked?.toLowerCase()).toContain(fragment.toLowerCase());
    }),
  );

  it.effect.each([
    ["trim", "/home/me"],
    ["keep", "/"],
    ["expire", "/home/me/Downloads"],
    ["expire", "/home/me/.t3/worktrees"],
  ] as const)("allows %s on %s", ([action, path]) =>
    withPaths(({ keys }) => {
      expect(folderRuleBlockedReason(rule({ action, path }), facts, keys)).toBeNull();
    }),
  );

  it.effect("blocks a folder that is missing or not a folder", () =>
    withPaths(({ keys }) => {
      expect(folderRuleBlockedReason(rule({}), { ...facts, exists: false }, keys)).not.toBeNull();
      expect(
        folderRuleBlockedReason(rule({}), { ...facts, directory: false }, keys),
      ).not.toBeNull();
    }),
  );
});
