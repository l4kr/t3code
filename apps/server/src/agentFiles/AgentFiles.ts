// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hashing local file contents is synchronous and needs no service.
import * as NodeCrypto from "node:crypto";

import {
  type AgentFileBundle,
  AgentFileBundle as AgentFileBundleSchema,
  type AgentFileContents,
  type AgentFileEntry,
  AgentFileError,
  type AgentFileInput,
  type AgentFileProblem,
  type AgentFileVersion,
  type AgentFileWriteInput,
  type AgentFileWriteResult,
  ClaudeSettings,
  CodexSettings,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { ATOMIC_WRITE_TEMP_PREFIX, writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_ITEM_BYTES = 8 * 1024 * 1024;
const MAX_ITEM_FILES = 2_000;
const MAX_DEPTH = 12;
const SKIPPED_NAMES = new Set(["node_modules", "__pycache__", ".git", ".venv", ".DS_Store"]);
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;
const REFUSED_CHARACTERS = /[<>:"|?*\\/\u0000-\u001f]/;

const isPortableName = (name: string) =>
  name.length > 0 &&
  name.length <= 200 &&
  !REFUSED_CHARACTERS.test(name) &&
  !/[. ]$/.test(name) &&
  !RESERVED_NAME.test(name);
const isSkipped = (name: string) =>
  SKIPPED_NAMES.has(name) ||
  /^\.env(?:\.|$)/i.test(name) ||
  name.startsWith(ATOMIC_WRITE_TEMP_PREFIX);
const isSyncedPath = (path: string) => {
  const names = path.split("/");
  return (
    names.length <= MAX_DEPTH && names.every((name) => isPortableName(name) && !isSkipped(name))
  );
};

interface FileContents {
  readonly path: string;
  readonly bytes: Uint8Array;
}

const TEXT_FILE =
  /\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|html?|css|xml|svg|[cm]?[jt]sx?|py|rb|sh|bash|zsh|fish|ps1)$/i;

const withUnixLineEndings = (path: string, bytes: Uint8Array) => {
  if (!TEXT_FILE.test(path) || !bytes.includes(13) || bytes.includes(0)) return bytes;
  return bytes.filter((byte, index) => byte !== 13 || bytes[index + 1] !== 10);
};

const hashOf = (files: ReadonlyArray<FileContents>) => {
  const hash = NodeCrypto.createHash("sha256");
  for (const { path, bytes } of files.toSorted((a, b) => (a.path < b.path ? -1 : 1))) {
    hash.update(`${Buffer.byteLength(path)}:${path}${bytes.length}:`).update(bytes);
  }
  return hash.digest("hex");
};

export const versionOf = (
  id: string,
  files: ReadonlyArray<FileContents>,
  at: number,
): AgentFileVersion => ({ id, hash: hashOf(files), at });

export const isNewer = (candidate: AgentFileVersion, than: AgentFileVersion | undefined) =>
  than === undefined ||
  candidate.at > than.at ||
  (candidate.at === than.at && (candidate.hash ?? "") > (than.hash ?? ""));

interface Location {
  readonly key: string;
  readonly kind: "instructions" | "skill";
  readonly agent: string;
  readonly path: string;
  readonly offered: boolean;
  readonly excluded?: string;
}

interface ScannedItem {
  readonly id: string;
  readonly path: string;
  readonly location: Location;
  readonly problem: AgentFileProblem | null;
  readonly hash: string | null;
  readonly modifiedAt: number;
}

const ItemRecord = Schema.Struct({
  hash: Schema.NullOr(Schema.String),
  at: Schema.Number,
  path: Schema.String,
  applying: Schema.optionalKey(Schema.Boolean),
});
type ItemRecord = typeof ItemRecord.Type;
const Records = Schema.fromJsonString(Schema.Record(Schema.String, ItemRecord));
const decodeRecords = Schema.decodeUnknownEffect(Records);
const encodeRecords = Schema.encodeEffect(Records);
const StoredBundle = Schema.fromJsonString(AgentFileBundleSchema);
const decodeStoredBundle = Schema.decodeUnknownEffect(StoredBundle);
const encodeStoredBundle = Schema.encodeEffect(StoredBundle);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

export class AgentFiles extends Context.Service<
  AgentFiles,
  {
    readonly entries: Effect.Effect<ReadonlyArray<AgentFileEntry>, AgentFileError>;
    readonly read: (input: AgentFileInput) => Effect.Effect<AgentFileContents, AgentFileError>;
    readonly write: (
      input: AgentFileWriteInput,
    ) => Effect.Effect<AgentFileWriteResult, AgentFileError>;
    readonly restore: (input: AgentFileInput) => Effect.Effect<void, AgentFileError>;
    readonly versions: Effect.Effect<ReadonlyArray<AgentFileVersion>, AgentFileError>;
    readonly bundle: (id: string) => Effect.Effect<Option.Option<AgentFileBundle>, AgentFileError>;
    readonly offer: (bundle: AgentFileBundle) => Effect.Effect<boolean, AgentFileError>;
    readonly awaitChange: Effect.Effect<void>;
  }
>()("t3/agentFiles/AgentFiles") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const lock = yield* Semaphore.make(1);
  const changes = yield* Queue.sliding<void>(1);
  const recordsPath = path.join(stateDir, "agent-files.json");
  const previousDirectory = path.join(stateDir, "agent-files-previous");
  const hashes = new Map<string, { readonly fingerprint: string; readonly hash: string }>();
  let records: Record<string, ItemRecord> | undefined;

  const writeFile = (filePath: string, contents: string | Uint8Array) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );
  const failWrite = (cause: unknown) => new AgentFileError({ reason: "write_failed", cause });
  const failRead = (cause: unknown) => new AgentFileError({ reason: "unreadable", cause });

  const loadRecords = Effect.gen(function* () {
    if (records !== undefined) return records;
    const text = yield* fs.readFileString(recordsPath).pipe(
      Effect.catchIf(isNotFound, () => Effect.succeed("{}")),
      Effect.mapError(failRead),
    );
    records = yield* decodeRecords(text).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Agent file sync history could not be read and starts over.", {
          cause,
        }).pipe(Effect.as({})),
      ),
    );
    return records;
  });
  const saveRecords = Effect.fnUntraced(function* (next: Record<string, ItemRecord>) {
    yield* encodeRecords(next).pipe(
      Effect.flatMap((text) => writeFile(recordsPath, text)),
      Effect.mapError(failWrite),
    );
    records = next;
  });

  const locations = Effect.gen(function* () {
    const instances = yield* serverSettings.getSettings.pipe(
      Effect.map(deriveProviderInstanceConfigMap),
      Effect.orElseSucceed((): ProviderInstanceConfigMap => ({})),
    );
    const instanceOf = (driver: string) => {
      const own = Object.entries(instances).filter(([, instance]) => instance.driver === driver);
      const enabled = own.filter(([, instance]) => resolveProviderInstanceEnabled(instance));
      const found =
        enabled.find(([id]) => id === driver) ??
        enabled[0] ??
        own.find(([id]) => id === driver) ??
        own[0];
      return { instance: found?.[1], enabled: enabled.length > 0 };
    };
    const variable = (instance: ProviderInstanceConfig | undefined, name: string) => {
      const value = instance?.environment?.findLast((entry) => entry.name === name)?.value;
      return (typeof value === "string" ? value : environment[name])?.trim() ?? "";
    };
    const claude = instanceOf("claudeAgent");
    const claudeSettings = Option.getOrElse(
      decodeClaudeSettings(claude.instance?.config ?? {}),
      () => DEFAULT_CLAUDE_SETTINGS,
    );
    const claudeHome = yield* resolveClaudeHomePath(claudeSettings, {
      CLAUDE_CONFIG_DIR: variable(claude.instance, "CLAUDE_CONFIG_DIR"),
    });
    const codex = instanceOf("codex");
    const codexSettings = Option.getOrElse(
      decodeCodexSettings(codex.instance?.config ?? {}),
      () => DEFAULT_CODEX_SETTINGS,
    );
    const codexVariable = variable(codex.instance, "CODEX_HOME");
    const { sharedHomePath: codexHome } = yield* resolveCodexHomeLayout(
      codexSettings.setupMode !== "managed" &&
        codexSettings.homePath.trim() === "" &&
        codexVariable !== ""
        ? { ...codexSettings, homePath: codexVariable }
        : codexSettings,
    );
    const antigravity = instanceOf("antigravity");
    const gemini = path.join(home, ".gemini");
    return [
      {
        key: "instructions/claude",
        kind: "instructions",
        agent: "Claude",
        path: path.join(claudeHome, "CLAUDE.md"),
        offered: claude.enabled,
      },
      {
        key: "instructions/codex",
        kind: "instructions",
        agent: "Codex",
        path: path.join(codexHome, "AGENTS.md"),
        offered: codex.enabled,
      },
      {
        key: "instructions/antigravity",
        kind: "instructions",
        agent: "Antigravity",
        path: path.join(gemini, "AGENTS.md"),
        offered: antigravity.enabled,
      },
      {
        key: "skills/claude",
        kind: "skill",
        agent: "Claude",
        path: path.join(claudeHome, "skills"),
        offered: false,
        excluded: "synced",
      },
      {
        key: "skills/codex",
        kind: "skill",
        agent: "Codex",
        path: path.join(codexHome, "skills"),
        offered: false,
      },
      {
        key: "skills/agents",
        kind: "skill",
        agent: "Agents",
        path: path.join(home, ".agents", "skills"),
        offered: false,
      },
      {
        key: "skills/antigravity",
        kind: "skill",
        agent: "Antigravity",
        path: path.join(gemini, "config", "skills"),
        offered: false,
      },
    ] satisfies ReadonlyArray<Location>;
  }).pipe(
    Effect.provideService(Path.Path, path),
    Effect.provideService(HostProcess.HomeDirectory, home),
  );

  const isLink = (target: string) =>
    fs.readLink(target).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const listFiles = Effect.fnUntraced(function* (root: string) {
    const files: Array<{ path: string; full: string; size: number; modifiedAt: number }> = [];
    let bytes = 0;
    let problem: AgentFileProblem | null = null;
    const pending: Array<{ readonly prefix: string; readonly depth: number }> = [
      { prefix: "", depth: 1 },
    ];
    while (pending.length > 0 && problem === null) {
      const { prefix, depth } = pending.pop()!;
      for (const entry of yield* fs.readDirectoryEntries(path.join(root, prefix))) {
        if (isSkipped(entry.name) || entry.type === "SymbolicLink") continue;
        const relative = `${prefix}${entry.name}`;
        const full = path.join(root, relative);
        const info = yield* fs.stat(full);
        if (info.type !== "Directory" && info.type !== "File") continue;
        if (!isPortableName(entry.name) || depth > MAX_DEPTH) {
          problem = "unsupported_name";
          break;
        }
        if (info.type === "Directory") {
          pending.push({ prefix: `${relative}/`, depth: depth + 1 });
          continue;
        }
        bytes += Number(info.size);
        if (bytes > MAX_ITEM_BYTES || files.length >= MAX_ITEM_FILES) {
          problem = "too_large";
          break;
        }
        files.push({
          path: relative,
          full,
          size: Number(info.size),
          modifiedAt: Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (time) => time.getTime(),
          }),
        });
      }
    }
    return { files, problem };
  });

  const itemFiles = Effect.fnUntraced(function* (location: Location, itemPath: string) {
    if (location.kind === "skill") return yield* listFiles(itemPath);
    const info = yield* fs.stat(itemPath);
    const size = Number(info.size);
    return {
      problem: size > MAX_ITEM_BYTES ? ("too_large" as const) : null,
      files: [
        {
          path: path.basename(itemPath),
          full: itemPath,
          size,
          modifiedAt: Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (time) => time.getTime(),
          }),
        },
      ],
    };
  });

  const readFiles = (files: ReadonlyArray<{ readonly path: string; readonly full: string }>) =>
    Effect.forEach(files, (file) =>
      fs.readFile(file.full).pipe(
        Effect.map((bytes): FileContents => ({
          path: file.path,
          bytes: withUnixLineEndings(file.path, bytes),
        })),
      ),
    );

  const scanItem = Effect.fnUntraced(function* (id: string, location: Location, itemPath: string) {
    const base = { id, location, path: itemPath };
    const { files, problem } = yield* itemFiles(location, itemPath);
    if (files.length === 0 && problem === null) return undefined;
    if (problem !== null) return { ...base, problem, hash: null, modifiedAt: 0 };
    const fingerprint = files.map((file) => `${file.path}:${file.size}:${file.modifiedAt}`).join();
    const known = hashes.get(itemPath);
    const hash = known?.fingerprint === fingerprint ? known.hash : hashOf(yield* readFiles(files));
    hashes.set(itemPath, { fingerprint, hash });
    return {
      ...base,
      problem: null,
      hash,
      modifiedAt: Math.floor(Math.max(...files.map((file) => file.modifiedAt))),
    };
  });

  const scanOne = Effect.fnUntraced(function* (id: string, location: Location, itemPath: string) {
    const unreadable = {
      id,
      location,
      path: itemPath,
      problem: "unreadable" as const,
      hash: null,
      modifiedAt: 0,
    };
    return yield* scanItem(id, location, itemPath).pipe(
      Effect.catch((error) =>
        isNotFound(error)
          ? isLink(itemPath).pipe(Effect.map((link) => (link ? unreadable : undefined)))
          : Effect.succeed(unreadable),
      ),
    );
  });

  const scan = Effect.gen(function* () {
    const items = new Map<string, ScannedItem>();
    const found = yield* locations;
    const emptied = new Set<string>();
    for (const location of found) {
      if (location.kind === "instructions") {
        const item = yield* scanOne(location.key, location, location.path);
        if (item !== undefined) items.set(item.id, item);
        continue;
      }
      const entries = yield* fs
        .readDirectoryEntries(location.path)
        .pipe(Effect.orElseSucceed(() => []));
      let count = 0;
      for (const { name, type } of entries) {
        if (name.startsWith(".") || name === location.excluded || type === "File") continue;
        const id = `${location.key}/${name}`;
        const item = yield* scanOne(id, location, path.join(location.path, name));
        if (item === undefined) continue;
        count += 1;
        items.set(
          id,
          isPortableName(name) ? item : { ...item, problem: "unsupported_name", hash: null },
        );
      }
      if (count === 0) emptied.add(location.key);
    }
    return { items, locations: found, emptied };
  });

  const locationOf = (id: string, known: ReadonlyArray<Location>) =>
    known.find((location) =>
      location.kind === "instructions" ? location.key === id : id.startsWith(`${location.key}/`),
    );
  const pathOf = (id: string, location: Location) =>
    location.kind === "instructions"
      ? location.path
      : path.join(location.path, id.slice(location.key.length + 1));

  const reconcile = Effect.gen(function* () {
    const current = yield* loadRecords;
    const scanned = yield* scan;
    const now = yield* Clock.currentTimeMillis;
    const next: Record<string, ItemRecord> = {};
    for (const [id, record] of Object.entries(current)) {
      const location = locationOf(id, scanned.locations);
      if (location === undefined || pathOf(id, location) !== record.path) continue;
      if (scanned.items.has(id) || record.hash === null) {
        next[id] = record;
      } else if (location.kind === "skill" && !scanned.emptied.has(location.key)) {
        next[id] =
          record.applying === true
            ? { ...record, at: 0, hash: null }
            : { hash: null, at: Math.max(record.at + 1, now), path: record.path };
      }
    }
    for (const item of scanned.items.values()) {
      if (item.hash === null) continue;
      const record = next[item.id];
      if (record?.hash === item.hash) {
        next[item.id] = { hash: item.hash, at: record.at, path: item.path };
      } else if (record?.applying === true) {
        next[item.id] = { ...record, applying: true };
      } else {
        next[item.id] = {
          hash: item.hash,
          at: Math.max(record === undefined ? 0 : record.at + 1, Math.min(item.modifiedAt, now)),
          path: item.path,
        };
      }
    }
    const [before, after] = yield* Effect.all([encodeRecords(current), encodeRecords(next)]).pipe(
      Effect.mapError(failWrite),
    );
    if (before !== after) yield* saveRecords(next);
    return { ...scanned, records: next };
  });

  const versionIn = (
    id: string,
    { records: known, items }: Effect.Success<typeof reconcile>,
  ): AgentFileVersion | undefined => {
    const record = known[id];
    if (record === undefined) return undefined;
    if (record.applying === true) return { id, hash: items.get(id)?.hash ?? null, at: 0 };
    return { id, hash: record.hash, at: record.at };
  };

  const readItem = Effect.fnUntraced(function* (item: ScannedItem) {
    const { files, problem } = yield* itemFiles(item.location, item.path).pipe(
      Effect.mapError(failRead),
    );
    if (problem !== null) return yield* new AgentFileError({ reason: problem });
    return yield* readFiles(files).pipe(Effect.mapError(failRead));
  });

  const toBundle = (version: AgentFileVersion, files: ReadonlyArray<FileContents>) => ({
    ...version,
    files: files.map((file) => ({ path: file.path, data: Base64.encode(file.bytes) })),
  });

  const previousPath = (id: string) =>
    path.join(
      previousDirectory,
      `${NodeCrypto.createHash("sha256").update(id).digest("hex")}.json`,
    );

  const savePrevious = Effect.fnUntraced(function* (item: ScannedItem) {
    const files = yield* readItem(item);
    const text = yield* encodeStoredBundle(toBundle(versionOf(item.id, files, 0), files)).pipe(
      Effect.mapError(failWrite),
    );
    yield* writeFile(previousPath(item.id), text).pipe(Effect.mapError(failWrite));
  });

  const removeFiles = Effect.fnUntraced(function* (root: string, files: ReadonlyArray<string>) {
    const folders = new Set<string>();
    for (const file of files) {
      yield* fs.remove(path.join(root, file), { force: true });
      const names = file.split("/");
      for (let depth = names.length - 1; depth > 0; depth -= 1)
        folders.add(names.slice(0, depth).join("/"));
    }
    for (const folder of [...folders].toSorted((a, b) => b.length - a.length)) {
      const target = path.join(root, folder);
      const left = yield* fs.readDirectory(target).pipe(Effect.orElseSucceed(() => ["unknown"]));
      if (left.length === 0) yield* fs.remove(target, { recursive: true });
    }
  });

  const place = Effect.fnUntraced(function* (
    location: Location,
    itemPath: string,
    files: ReadonlyArray<FileContents> | null,
  ) {
    if (location.kind === "instructions") {
      if (files !== null) yield* writeFile(itemPath, files[0]!.bytes);
      return;
    }
    const linked = yield* isLink(itemPath);
    if (files === null) {
      if (linked) return yield* fs.remove(itemPath);
      const { files: present } = yield* listFiles(itemPath);
      yield* removeFiles(
        itemPath,
        present.map((file) => file.path),
      );
      const left = yield* fs.readDirectory(itemPath);
      if (left.length === 0) yield* fs.remove(itemPath, { recursive: true });
      return;
    }
    yield* fs.makeDirectory(itemPath, { recursive: true });
    const wanted = new Set(files.map((file) => file.path));
    const { files: present } = yield* listFiles(itemPath);
    yield* removeFiles(
      itemPath,
      present.flatMap((file) => (wanted.has(file.path) ? [] : [file.path])),
    );
    for (const file of files.toSorted((a, b) => (a.path < b.path ? -1 : 1))) {
      const names = file.path.split("/");
      const target = path.join(itemPath, ...names);
      const present = yield* fs.stat(target).pipe(
        Effect.asSome,
        Effect.catchIf(isNotFound, () => Effect.succeedNone),
      );
      if (Option.isSome(present) && present.value.type === "Directory") {
        return yield* new AgentFileError({ reason: "write_failed" });
      }
      const isNew = Option.isNone(present);
      yield* writeFile(target, file.bytes);
      if (isNew && platform !== "win32") {
        const isScript = file.bytes[0] === 35 && file.bytes[1] === 33;
        yield* fs.chmod(target, isScript ? 0o755 : 0o644);
      }
    }
  });

  const replace = Effect.fnUntraced(function* (
    version: AgentFileVersion,
    location: Location,
    files: ReadonlyArray<FileContents> | null,
    state: Effect.Success<typeof reconcile>,
  ) {
    const itemPath = pathOf(version.id, location);
    const item = state.items.get(version.id);
    if (item !== undefined && item.problem !== null) {
      return yield* new AgentFileError({ reason: item.problem });
    }
    if (location.kind === "skill") {
      const steps = (files ?? []).flatMap((file) =>
        file.path.split("/").map((_, index, names) => names.slice(0, index + 1).join("/")),
      );
      for (const step of new Set(steps))
        if (yield* isLink(path.join(itemPath, step)))
          return yield* new AgentFileError({ reason: "write_failed" });
    }
    if (item !== undefined && state.records[version.id]?.applying !== true) {
      yield* savePrevious(item);
    }
    const record = { hash: version.hash, at: version.at, path: itemPath };
    yield* saveRecords({ ...state.records, [version.id]: { ...record, applying: true } });
    yield* place(location, itemPath, files).pipe(Effect.mapError(failWrite));
    yield* saveRecords({ ...state.records, [version.id]: record });
    hashes.delete(itemPath);
  });

  const nextTime = (id: string, state: Effect.Success<typeof reconcile>) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => Math.max(now, (state.records[id]?.at ?? 0) + 1)),
    );

  const readPrevious = (id: string) =>
    fs.readFileString(previousPath(id)).pipe(
      Effect.flatMap(decodeStoredBundle),
      Effect.mapError((cause) => new AgentFileError({ reason: "not_found", cause })),
    );

  const decodeFiles = (bundle: AgentFileBundle) =>
    Effect.forEach(bundle.files, ({ path: file, data }) =>
      Effect.fromResult(Base64.decode(data)).pipe(
        Effect.map((bytes): FileContents => ({ path: file, bytes })),
        Effect.mapError(failRead),
      ),
    );

  const entries = lock.withPermits(1)(
    Effect.gen(function* () {
      const { items, locations: known } = yield* scan;
      const kept = new Set(
        yield* fs.readDirectory(previousDirectory).pipe(Effect.orElseSucceed(() => [])),
      );
      const hasPrevious = (id: string) => kept.has(path.basename(previousPath(id)));
      const tilde = (file: string) =>
        file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
      const missing = Object.keys(yield* loadRecords).filter(
        (id) => !items.has(id) && hasPrevious(id),
      );
      const ids = new Set([
        ...known.flatMap((location) => (location.offered ? [location.key] : [])),
        ...items.keys(),
        ...missing,
      ]);
      return [...ids]
        .flatMap((id): ReadonlyArray<AgentFileEntry> => {
          const location = locationOf(id, known);
          if (location === undefined) return [];
          const itemPath = pathOf(id, location);
          return [
            {
              id,
              kind: location.kind,
              agent: location.agent,
              name: path.basename(itemPath),
              path: tilde(itemPath),
              exists: items.has(id),
              hasPrevious: hasPrevious(id),
              problem: items.get(id)?.problem ?? null,
            },
          ];
        })
        .toSorted((a, b) =>
          a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind === "instructions" ? -1 : 1,
        );
    }),
  );

  const editedFile = Effect.fnUntraced(function* (id: string) {
    const location = locationOf(id, yield* locations);
    if (location === undefined || !isPortableName(path.basename(id))) {
      return yield* new AgentFileError({ reason: "not_found" });
    }
    const itemPath = pathOf(id, location);
    return location.kind === "instructions" ? itemPath : path.join(itemPath, "SKILL.md");
  });
  const readEdited = Effect.fnUntraced(function* (file: string) {
    const bytes = yield* fs.readFile(file).pipe(
      Effect.map((found) => withUnixLineEndings(file, found)),
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeedNone),
      Effect.mapError(failRead),
    );
    if (Option.isNone(bytes)) return { contents: "", revision: null };
    if (bytes.value.length > MAX_ITEM_BYTES) {
      return yield* new AgentFileError({ reason: "too_large" });
    }
    return {
      contents: new TextDecoder().decode(bytes.value),
      revision: hashOf([{ path: "", bytes: bytes.value }]),
    };
  });

  const read: AgentFiles["Service"]["read"] = Effect.fn("AgentFiles.read")(function* ({ id }) {
    return yield* readEdited(yield* editedFile(id));
  });

  const write: AgentFiles["Service"]["write"] = Effect.fn("AgentFiles.write")(function* (input) {
    const file = yield* editedFile(input.id);
    if ((yield* readEdited(file)).revision !== input.revision) {
      return { status: "changed" as const };
    }
    const state = yield* reconcile;
    const item = state.items.get(input.id);
    if (item !== undefined && item.problem === null) yield* savePrevious(item);
    yield* writeFile(file, input.contents).pipe(Effect.mapError(failWrite));
    yield* Queue.offer(changes, undefined);
    return { status: "saved" as const, revision: (yield* readEdited(file)).revision };
  }, lock.withPermits(1));

  const restore: AgentFiles["Service"]["restore"] = Effect.fn("AgentFiles.restore")(function* ({
    id,
  }) {
    const location = locationOf(id, yield* locations);
    if (location === undefined) return yield* new AgentFileError({ reason: "not_found" });
    const files = yield* readPrevious(id).pipe(Effect.flatMap(decodeFiles));
    const state = yield* reconcile;
    yield* replace(versionOf(id, files, yield* nextTime(id, state)), location, files, state);
    yield* Queue.offer(changes, undefined);
  }, lock.withPermits(1));

  const versions = lock.withPermits(1)(
    reconcile.pipe(
      Effect.map((state) =>
        Object.keys(state.records)
          .toSorted()
          .flatMap((id) => {
            const version = versionIn(id, state);
            return version === undefined || (state.items.get(id)?.problem ?? null) !== null
              ? []
              : [version];
          }),
      ),
    ),
  );

  const bundle: AgentFiles["Service"]["bundle"] = Effect.fn("AgentFiles.bundle")(function* (id) {
    const state = yield* reconcile;
    const version = versionIn(id, state);
    if (version === undefined || version.at === 0) return Option.none();
    if (version.hash === null) return Option.some({ ...version, files: [] });
    const item = state.items.get(id);
    if (item === undefined || item.problem !== null) return Option.none();
    const files = yield* readItem(item);
    return hashOf(files) === version.hash ? Option.some(toBundle(version, files)) : Option.none();
  }, lock.withPermits(1));

  const offer: AgentFiles["Service"]["offer"] = Effect.fn("AgentFiles.offer")(function* (incoming) {
    const files = yield* decodeFiles(incoming);
    const location = locationOf(incoming.id, yield* locations);
    const isSkill = location?.kind === "skill";
    const name = path.basename(incoming.id);
    const bytes = files.reduce((total, file) => total + file.bytes.length, 0);
    if (
      location === undefined ||
      !Number.isSafeInteger(incoming.at) ||
      incoming.at <= 0 ||
      (isSkill && (!isPortableName(name) || name.startsWith(".") || name === location.excluded)) ||
      !files.every((file) => isSyncedPath(file.path)) ||
      new Set(files.map((file) => file.path.toLowerCase())).size !== files.length ||
      (incoming.hash === null
        ? !isSkill || files.length > 0
        : hashOf(files) !== incoming.hash ||
          (isSkill
            ? files.length === 0
            : files.length !== 1 || files[0]!.path !== path.basename(location.path)))
    ) {
      return yield* new AgentFileError({ reason: "unsupported_name" });
    }
    if (bytes > MAX_ITEM_BYTES || files.length > MAX_ITEM_FILES) {
      return yield* new AgentFileError({ reason: "too_large" });
    }
    const state = yield* reconcile;
    const clashes = [...state.items.keys()].some(
      (id) => id !== incoming.id && id.toLowerCase() === incoming.id.toLowerCase(),
    );
    if (clashes && incoming.hash !== null) {
      return yield* new AgentFileError({ reason: "unsupported_name" });
    }
    const current = versionIn(incoming.id, state);
    const version = { id: incoming.id, hash: incoming.hash, at: incoming.at };
    if (current?.hash === version.hash) {
      const record = state.records[incoming.id]!;
      if (record.applying === true || record.at < version.at) {
        yield* saveRecords({
          ...state.records,
          [incoming.id]: { hash: version.hash, at: version.at, path: record.path },
        });
      }
      return false;
    }
    if (!isNewer(version, current)) return false;
    if (version.hash === null && !state.items.has(incoming.id)) {
      yield* saveRecords({
        ...state.records,
        [incoming.id]: { hash: null, at: version.at, path: pathOf(incoming.id, location) },
      });
      return false;
    }
    yield* replace(version, location, version.hash === null ? null : files, state);
    yield* Queue.offer(changes, undefined);
    return true;
  }, lock.withPermits(1));

  return AgentFiles.of({
    entries,
    read,
    write,
    restore,
    versions,
    bundle,
    offer,
    awaitChange: Queue.take(changes).pipe(Effect.asVoid),
  });
});

export const layer = Layer.effect(AgentFiles, make);
