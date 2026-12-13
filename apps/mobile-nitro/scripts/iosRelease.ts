// oxlint-disable effecttsgo/node-builtin-import -- a release script run from a Mac, not app code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export interface IpaBundle {
  readonly path: string;
  readonly bundleId: string;
  readonly version: string;
  readonly build: string;
  readonly urlSchemes: ReadonlyArray<string>;
  readonly entitlements: Record<string, unknown>;
}

export interface ExpectedIpa {
  readonly prefix: string;
  readonly team: string;
  readonly version: string;
  readonly build: string;
  readonly suffixes: { readonly share: string; readonly widget: string };
}

export function buildNumber(now: Date): string {
  const iso = now.toISOString();
  const day = iso.slice(0, 10).replaceAll("-", "");
  const time = Number.parseInt(iso.slice(11, 19).replaceAll(":", ""), 10);
  return `${day}.${time}`;
}

const L4KR_KEYCHAIN_GROUP = "net.genoslab.l4kr";
const L4KR_URL_SCHEME = "l4kr-t3code";

export function releaseVersion(tag: string): string {
  const match = /^v(\d+\.\d+\.\d+)(?:-[\w.]+)?$/.exec(tag);
  if (!match) throw new Error(`${tag} is not a vX.Y.Z release tag`);
  return match[1]!;
}

export function releaseAssets(version: string) {
  return { ipa: `T3-Code-${version}-iOS.ipa`, dsyms: `T3-Code-${version}-iOS-dSYMs.zip` };
}

export function dsymZipProblems(entries: ReadonlyArray<string>): string[] {
  const tops = [...new Set(entries.map((entry) => entry.split("/")[0]!))];
  return [
    ...tops
      .filter((top) => top.startsWith("._") || !top.endsWith(".dSYM"))
      .map((top) => `${top} is not a dSYM`),
    ...(tops.includes("ReactNitro.app.dSYM") ? [] : ["ReactNitro.app.dSYM is missing"]),
  ];
}

export function ipaProblems(bundles: ReadonlyArray<IpaBundle>, expected: ExpectedIpa): string[] {
  const group = `group.${expected.prefix}`;
  const wanted = [
    { name: "ReactNitro.app", bundleId: expected.prefix, push: true },
    {
      name: "ReactNitroShare.appex",
      bundleId: `${expected.prefix}.${expected.suffixes.share}`,
      push: false,
    },
    {
      name: "ReactNitroWidgets.appex",
      bundleId: `${expected.prefix}.${expected.suffixes.widget}`,
      push: false,
    },
  ];
  return wanted.flatMap((target) => {
    const found = bundles.find((entry) => NodePath.basename(entry.path) === target.name);
    if (!found) return [`${target.name} is missing`];
    const problems: string[] = [];
    if (found.bundleId !== target.bundleId)
      problems.push(`${target.name} is ${found.bundleId}, not ${target.bundleId}`);
    if (target.push) {
      const keychain = found.entitlements["keychain-access-groups"];
      const team = Array.isArray(keychain) ? String(keychain[0]).split(".")[0] : undefined;
      if (team !== expected.team)
        problems.push(`${target.name} is signed for ${String(team)}, not ${expected.team}`);
      const groups = Array.isArray(keychain) ? keychain.map(String) : [];
      const wantedGroups = [`${team}.${found.bundleId}`, `${team}.${L4KR_KEYCHAIN_GROUP}`];
      if (groups.join(", ") !== wantedGroups.join(", "))
        problems.push(
          `${target.name} keychain groups are ${groups.join(", ")}, not ${wantedGroups.join(", ")}`,
        );
      if (!found.urlSchemes.includes(L4KR_URL_SCHEME))
        problems.push(`${target.name} doesn't open ${L4KR_URL_SCHEME} links`);
    }
    const groups = found.entitlements["com.apple.security.application-groups"];
    if (!Array.isArray(groups) || !groups.includes(group))
      problems.push(`${target.name} is not in ${group}`);
    const aps = found.entitlements["aps-environment"];
    if (target.push && typeof aps !== "string")
      problems.push(`${target.name} cannot receive notifications`);
    else if (target.push && aps !== "production")
      problems.push(`${target.name} sends notifications to ${String(aps)}, not production`);
    if (found.version !== expected.version || found.build !== expected.build)
      problems.push(
        `${target.name} is build ${found.version} (${found.build}), not ${expected.version} (${expected.build})`,
      );
    return problems;
  });
}

function run(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.ExecFileSyncOptions = {},
) {
  return NodeChildProcess.execFileSync(command, args, { stdio: "inherit", ...options });
}

function readPlist(path: string): Record<string, unknown> {
  return JSON.parse(
    NodeChildProcess.execFileSync("plutil", ["-convert", "json", "-o", "-", path], {
      encoding: "utf8",
    }),
  ) as Record<string, unknown>;
}

function readEntitlements(bundlePath: string): Record<string, unknown> {
  const xml = NodeChildProcess.execFileSync(
    "codesign",
    ["-d", "--entitlements", "-", "--xml", bundlePath],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  if (!xml.trim()) return {};
  return JSON.parse(
    NodeChildProcess.execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], {
      input: xml,
      encoding: "utf8",
    }),
  ) as Record<string, unknown>;
}

function readIpa(ipaPath: string, workDir: string): IpaBundle[] {
  const unpacked = NodePath.join(workDir, "unpacked");
  NodeFS.rmSync(unpacked, { recursive: true, force: true });
  run("ditto", ["-x", "-k", ipaPath, unpacked]);
  const app = NodePath.join(unpacked, "Payload", "ReactNitro.app");
  const plugIns = NodePath.join(app, "PlugIns");
  const paths = [
    app,
    ...(NodeFS.existsSync(plugIns)
      ? NodeFS.readdirSync(plugIns).map((name) => NodePath.join(plugIns, name))
      : []),
  ];
  return paths.map((path) => {
    const info = readPlist(NodePath.join(path, "Info.plist"));
    const urlTypes = Array.isArray(info.CFBundleURLTypes) ? info.CFBundleURLTypes : [];
    return {
      path,
      bundleId: String(info.CFBundleIdentifier),
      urlSchemes: urlTypes.flatMap((type: { CFBundleURLSchemes?: unknown }) =>
        Array.isArray(type.CFBundleURLSchemes) ? type.CFBundleURLSchemes.map(String) : [],
      ),
      version: String(info.CFBundleShortVersionString),
      build: String(info.CFBundleVersion),
      entitlements: readEntitlements(path),
    };
  });
}

function projectSetting(pbxproj: string, name: string): string {
  const match = new RegExp(`${name} = ([^;]+);`).exec(pbxproj);
  if (!match) throw new Error(`${name} is not in the Xcode project`);
  return match[1]!.replaceAll('"', "").trim();
}

function appStoreConnectKey(): { id: string; issuer: string; path: string } {
  const home = process.env.HOME ?? "";
  const envFile = NodePath.join(home, ".appstoreconnect", "t3code.env");
  const fromFile = (name: string) =>
    NodeFS.existsSync(envFile)
      ? new RegExp(`^\\s*(?:export\\s+)?${name}=["']?([^"'\\s]+)`, "m").exec(
          NodeFS.readFileSync(envFile, "utf8"),
        )?.[1]
      : undefined;
  const id = process.env.ASC_KEY_ID ?? fromFile("ASC_KEY_ID");
  const issuer = process.env.ASC_ISSUER_ID ?? fromFile("ASC_ISSUER_ID");
  if (!id || !issuer)
    throw new Error(`Set ASC_KEY_ID and ASC_ISSUER_ID, or put them in ${envFile}.`);
  const path = NodePath.join(home, ".appstoreconnect", "private_keys", `AuthKey_${id}.p8`);
  if (!NodeFS.existsSync(path)) throw new Error(`${path} is missing.`);
  return { id, issuer, path };
}

function gh(args: ReadonlyArray<string>, files: ReadonlyArray<string> = []) {
  const local = NodeChildProcess.spawnSync("gh", ["auth", "status"], { stdio: "ignore" });
  if (local.status === 0) return run("gh", [...args, ...files]);
  const host = process.env.T3_RELEASE_GH_HOST ?? "nikador";
  const dir = `.cache/t3code-ios-release/${process.pid}`;
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  run("ssh", [host, `mkdir -p ${dir}`]);
  try {
    if (files.length > 0) run("scp", ["-q", ...files, `${host}:${dir}/`]);
    const remoteFiles = files.map((file) => `${dir}/${NodePath.basename(file)}`);
    run("ssh", [host, `bash -lc ${quote(["gh", ...args, ...remoteFiles].map(quote).join(" "))}`]);
  } finally {
    run("ssh", [host, `rm -rf ${dir}`]);
  }
}

function main() {
  const appRoot = NodePath.resolve(import.meta.dirname, "..");
  const repoRoot = NodePath.resolve(appRoot, "../..");
  const prefix = process.env.T3_BUNDLE_ID_PREFIX ?? "com.l4kr.t3code";
  const suffixes = {
    share: process.env.T3_SHARE_BUNDLE_SUFFIX ?? "sharing",
    widget: process.env.T3_WIDGET_BUNDLE_SUFFIX ?? "widgets",
  };
  const team = process.env.APPLE_TEAM_ID ?? "9PLQMFXJH4";
  const key = appStoreConnectKey();
  const tagIndex = process.argv.indexOf("--release");
  const tag = tagIndex === -1 ? undefined : process.argv[tagIndex + 1];
  if (tagIndex !== -1 && !tag) throw new Error("--release needs the release's tag.");
  const repo = process.env.T3_RELEASE_REPO ?? "l4kr/t3code";
  if (tag) gh(["release", "view", tag, "--repo", repo, "--json", "tagName"]);
  const workDir = NodePath.join(appRoot, ".nitro", "ios-release");
  NodeFS.rmSync(workDir, { recursive: true, force: true });
  NodeFS.mkdirSync(workDir, { recursive: true });

  const pbxproj = NodeFS.readFileSync(
    NodePath.join(appRoot, "ios/ReactNitro.xcodeproj/project.pbxproj"),
    "utf8",
  );
  const version = tag
    ? releaseVersion(tag)
    : (process.env.T3_MARKETING_VERSION ?? projectSetting(pbxproj, "MARKETING_VERSION"));
  const assets = releaseAssets(version);
  const build = buildNumber(new Date());
  console.log(`Building ${prefix} ${version} (${build}) for team ${team}`);

  run("vp", ["run", "--filter", "@t3tools/mobile-nitro", "prepare:native"], { cwd: repoRoot });

  const archive = NodePath.join(workDir, "ReactNitro.xcarchive");
  run(
    "xcodebuild",
    [
      "archive",
      "-project",
      NodePath.join(appRoot, "ios/ReactNitro.xcodeproj"),
      "-scheme",
      "ReactNitro",
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=iOS",
      "-archivePath",
      archive,
      "-clonedSourcePackagesDirPath",
      NodePath.join(appRoot, ".nitro/ios/SourcePackages"),
      "-derivedDataPath",
      NodePath.join(appRoot, ".nitro/ios/DerivedData"),
      "-scmProvider",
      "system",
      "CODE_SIGN_STYLE=Manual",
      "CODE_SIGN_IDENTITY=-",
      "PROVISIONING_PROFILE_SPECIFIER=",
      "PROVISIONING_PROFILE_REQUIRED=NO",
      "PROVISIONING_PROFILE_SUPPORTED=NO",
      "AD_HOC_CODE_SIGNING_ALLOWED=YES",
      "CODE_SIGNING_REQUIRED=NO",
      `DEVELOPMENT_TEAM=${team}`,
      `AppIdentifierPrefix=${team}.`,
      `T3_BUNDLE_ID_PREFIX=${prefix}`,
      `T3_SHARE_BUNDLE_SUFFIX=${suffixes.share}`,
      `T3_WIDGET_BUNDLE_SUFFIX=${suffixes.widget}`,
      `APP_DISPLAY_NAME=${process.env.T3_DISPLAY_NAME ?? "T3 Code"}`,
      `MARKETING_VERSION=${version}`,
      `CURRENT_PROJECT_VERSION=${build}`,
    ],
    { cwd: repoRoot },
  );

  const options = NodePath.join(workDir, "ExportOptions.plist");
  run("plutil", ["-create", "xml1", options]);
  for (const [name, value] of [
    ["method", "release-testing"],
    ["destination", "export"],
    ["teamID", team],
    ["signingStyle", "automatic"],
  ] as const) {
    run("plutil", ["-insert", name, "-string", value, options]);
  }
  const exportDir = NodePath.join(workDir, "export");
  run("xcodebuild", [
    "-exportArchive",
    "-archivePath",
    archive,
    "-exportPath",
    exportDir,
    "-exportOptionsPlist",
    options,
    "-allowProvisioningUpdates",
    "-authenticationKeyPath",
    key.path,
    "-authenticationKeyID",
    key.id,
    "-authenticationKeyIssuerID",
    key.issuer,
  ]);
  const exported = NodeFS.readdirSync(exportDir).find((name) => name.endsWith(".ipa"));
  if (!exported) throw new Error(`No IPA in ${exportDir}`);
  const ipa = NodePath.join(workDir, assets.ipa);
  NodeFS.renameSync(NodePath.join(exportDir, exported), ipa);

  const problems = ipaProblems(readIpa(ipa, workDir), {
    prefix,
    team,
    version,
    build,
    suffixes,
  });
  if (problems.length > 0) throw new Error(`The IPA is not shippable:\n${problems.join("\n")}`);

  const dsyms = NodePath.join(workDir, assets.dsyms);
  run("ditto", [
    "-c",
    "-k",
    "--norsrc",
    "--noextattr",
    "--noacl",
    NodePath.join(archive, "dSYMs"),
    dsyms,
  ]);
  const dsymProblems = dsymZipProblems(
    NodeChildProcess.execFileSync("zipinfo", ["-1", dsyms], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean),
  );
  if (dsymProblems.length > 0)
    throw new Error(`The dSYMs zip is not usable:\n${dsymProblems.join("\n")}`);
  console.log(`Verified ${ipa} (${version}, build ${build})\nDebug symbols ${dsyms}`);

  if (tag) {
    gh(["release", "upload", tag, "--repo", repo, "--clobber"], [dsyms]);
    gh(["release", "upload", tag, "--repo", repo, "--clobber"], [ipa]);
    console.log(`Attached both to https://github.com/${repo}/releases/tag/${tag}`);
  }
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
