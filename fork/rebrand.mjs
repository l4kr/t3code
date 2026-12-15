#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const NAME = "l4code";

const EXCLUDED = [
  /^\.repos\//,
  /^\.github\//,
  /^fork\//,
  /^apps\/marketing\//,
  /^patches\//,
  /^apps\/server\/src\/triage\//,
  /^packages\/(shared|contracts)\/src\/speech\.test\.ts$/,
  /^packages\/shared\/src\/paletteSearch\.test\.ts$/,
  /^apps\/server\/src\/speech\/SpeechService\.test\.ts$/,
  /^apps\/server\/src\/activity\/MachineActivity\.test\.ts$/,
  /^native\/kde-snap-shot\/src\/activate\.test\.ts$/,
  /^scripts\/notify-discord-release(\.test)?\.ts$/,
  /^third-party-licenses/,
  /^(AGENTS|CLAUDE|TRADEMARK|FORK|README)\.md$/,
  /(^|\/)LICENSE[^/]*$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /\.(png|jpe?g|gif|webp|ico|icns|car|ttf|otf|woff2?|mp3|mp4|mov|zip|gz|tgz|wasm|node|jar|keystore|sqlite|db|pdf)$/i,
];

const UPSTREAM_NAMES =
  /T3 Code(?= ?\((?:Alpha|Beta|Nightly|Dev)\)|\.app|\.exe| Helper| Setup|[\\/](?=[\w.~-]))|(?<=[\\/]|Written by |(?:ELECTRON_APP|CODEX_CLIENT)_NAME = "|clientInfo: \{ name: "(?:T3 Code", title: ")?|"clientInfo":\{"name":"(?:T3 Code","title":")?)T3 Code/g;
const WORKFLOW_GLOBAL = /(?<=`)T3(?=`)|(?<== )T3(?=;)/g;

const PRODUCT = /T3 Code/g;
const LABEL = /(?<=(?:\bapp: |[Ll]abel=)")T3(?=")|(?<=>)T3(?=<)|(?<=\b(?:Open|in) )T3(?=["`])/g;
const ENCODED = /T3(?:%20|\+)Code/g;
const WORDMARK = />T3<\/(b|strong)> Code/g;
const ALBUM = /(?<=(?:Movies|Pictures)\/)T3 Code(?=")/g;
const NOT_PRODUCT = String.raw`(?:[Cc]ode|Connect|Chat|Tools?|Mode-Limit|extends)\b|Tools’`;
const ARTICLE = new RegExp(String.raw`(?<![\p{L}\p{N}_])([Aa]) (?=${NAME}\b)`, "gu");
const HEADER = String.raw`[A-Z][a-z]+-[A-Z]|INSIGHT-`;
const STANDALONE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_$@./\\#-])T3(?=[  -](?!${NOT_PRODUCT}|${HEADER})[\p{L}(]|['’]s\b)`,
  "gu",
);
const STANDALONE_PROSE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_$@./\\#-])T3(?![\p{L}\p{N}_]|[  -](?:${NOT_PRODUCT})|\.[\p{L}\p{N}])`,
  "gu",
);

const isProse = (path) => /\/i18n\/translations\/[^/]+\.json$/.test(path) || /\.mdx?$/i.test(path);

export function included(path) {
  return !EXCLUDED.some((pattern) => pattern.test(path));
}

export function rebrandText(text, path = "") {
  const kept = [];
  const hold = (match) => `\u0000${kept.push(match) - 1}\u0000`;
  let out = text
    .replace(WORDMARK, ">L4</$1> code")
    .replace(ALBUM, NAME)
    .replace(ENCODED, NAME)
    .replace(UPSTREAM_NAMES, hold)
    .replace(WORKFLOW_GLOBAL, hold);
  out = out.replace(PRODUCT, NAME).replace(LABEL, NAME);
  out = out.replace(isProse(path) ? STANDALONE_PROSE : STANDALONE, NAME);
  if (!/\/i18n\/translations\//.test(path)) out = out.replace(ARTICLE, "$1n ");
  return out.replace(/\u0000(\d+)\u0000/g, (_, index) => kept[Number(index)]);
}

function trackedFiles(root) {
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z", "--", ".", ":!.repos"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter(Boolean);
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

export function rebrandTree(root, files = trackedFiles(root)) {
  const changed = [];
  for (const file of files) {
    if (!included(file)) continue;
    const full = NodePath.join(root, file);
    let stat;
    try {
      stat = NodeFS.lstatSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const buffer = NodeFS.readFileSync(full);
    if (isBinary(buffer)) continue;
    const before = buffer.toString("utf8");
    const after = rebrandText(before, file);
    if (after !== before) {
      NodeFS.writeFileSync(full, after);
      changed.push(file);
    }
  }
  return changed;
}

const CATALOG_APPS = ["apps/web", "apps/mobile", "apps/desktop"];

function readCatalogs(root, app) {
  const dir = NodePath.join(root, app, "src/i18n/translations");
  if (!NodeFS.existsSync(dir)) return new Map();
  return new Map(
    NodeFS.readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name, JSON.parse(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"))]),
  );
}

function rebrandValue(value, path) {
  return JSON.parse(rebrandText(JSON.stringify(value), path));
}

export function carryTranslations(before, after, upstreamEnglish = {}) {
  const english = (catalogs) => catalogs.get("en.json") ?? {};
  const oldEnglish = { ...upstreamEnglish, ...english(before) };
  const newEnglish = english(after);
  const byText = new Map();
  for (const [key, value] of Object.entries(oldEnglish)) {
    if (key in newEnglish) continue;
    const text = JSON.stringify(rebrandValue(value, "x/i18n/translations/en.json")).replace(
      ARTICLE,
      "$1n ",
    );
    byText.set(text, [...(byText.get(text) ?? []), key]);
  }
  let carried = 0;
  for (const [key, value] of Object.entries(newEnglish)) {
    const oldKeys = byText.get(JSON.stringify(value));
    if (oldKeys === undefined) continue;
    let filled = false;
    for (const [locale, catalog] of after) {
      if (locale === "en.json" || catalog[key] !== undefined) continue;
      const previous = oldKeys
        .map((oldKey) => before.get(locale)?.[oldKey])
        .find((entry) => entry !== undefined);
      if (previous === undefined) continue;
      catalog[key] = rebrandValue(previous, `x/i18n/translations/${locale}`);
      filled = true;
    }
    if (filled) carried++;
  }
  return carried;
}

function writeCatalogs(root, app, catalogs) {
  const dir = NodePath.join(root, app, "src/i18n/translations");
  for (const [name, catalog] of catalogs) {
    const file = NodePath.join(dir, name);
    const original = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    const ordered = Object.fromEntries(
      Object.keys(original)
        .concat(Object.keys(catalog).filter((key) => !(key in original)))
        .filter((key) => key in catalog)
        .map((key) => [key, catalog[key]]),
    );
    NodeFS.writeFileSync(file, `${JSON.stringify(ordered, null, 2)}\n`);
  }
}

function readRaw(root, app) {
  const dir = NodePath.join(root, app, "src/i18n/translations");
  if (!NodeFS.existsSync(dir)) return new Map();
  return new Map(
    NodeFS.readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [
        NodePath.join(app, "src/i18n/translations", name),
        NodeFS.readFileSync(NodePath.join(dir, name), "utf8"),
      ]),
  );
}

function mergingEnglish(root, app) {
  try {
    return JSON.parse(
      NodeChildProcess.execFileSync(
        "git",
        ["show", `MERGE_HEAD:${app}/src/i18n/translations/en.json`],
        { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 },
      ),
    );
  } catch {
    return {};
  }
}

export function rebrandWithCatalogs(root) {
  const snapshots = CATALOG_APPS.map((app) => [app, readCatalogs(root, app), readRaw(root, app)]);
  const changed = rebrandTree(root);
  for (const [app, before, raw] of snapshots) {
    if (before.size === 0) continue;
    NodeChildProcess.execFileSync("vp", ["run", "i18n:generate"], {
      cwd: NodePath.join(root, app),
      stdio: ["ignore", 2, 2],
    });
    const after = readCatalogs(root, app);
    const carried = carryTranslations(before, after, mergingEnglish(root, app));
    writeCatalogs(root, app, after);
    NodeChildProcess.execFileSync("vp", ["fmt", NodePath.join(app, "src/i18n/translations")], {
      cwd: root,
      stdio: "ignore",
    });
    for (const [file, text] of readRaw(root, app)) {
      if (raw.get(file) !== text) changed.push(file);
    }
    console.error(`${app}: carried ${carried} translations to new keys`);
  }
  return changed;
}

function main(argv) {
  if (argv[0] === "--stdin") {
    const input = NodeFS.readFileSync(0);
    const path = argv[1] ?? "";
    process.stdout.write(
      included(path) && !isBinary(input) ? rebrandText(input.toString("utf8"), path) : input,
    );
    return;
  }
  const root = NodeChildProcess.execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  if (argv.includes("--check")) {
    const pending = trackedFiles(root).filter((file) => {
      if (!included(file)) return false;
      const full = NodePath.join(root, file);
      if (!NodeFS.existsSync(full) || !NodeFS.lstatSync(full).isFile()) return false;
      const buffer = NodeFS.readFileSync(full);
      return (
        !isBinary(buffer) && rebrandText(buffer.toString("utf8"), file) !== buffer.toString("utf8")
      );
    });
    for (const file of pending) console.log(file);
    process.exitCode = pending.length > 0 ? 1 : 0;
    return;
  }
  const changed = argv.includes("--i18n") ? rebrandWithCatalogs(root) : rebrandTree(root);
  if (argv.includes("--stage") && changed.length > 0) {
    NodeChildProcess.execFileSync("git", ["add", "--", ...changed], { cwd: root });
  }
  for (const file of changed) console.log(file);
}

if (
  process.argv[1] &&
  NodeFS.existsSync(process.argv[1]) &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
