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
  readonly entitlements: Record<string, unknown>;
}

export interface ExpectedIpa {
  readonly prefix: string;
  readonly team: string;
  readonly version: string;
  readonly build: string;
}

const EXTENSIONS = [
  { name: "ReactNitroShare.appex", suffix: ".share" },
  { name: "ReactNitroWidgets.appex", suffix: ".widget" },
] as const;

export function nextBuildNumber(source: unknown, bundleId: string, floor: number): number {
  const apps = (source as { apps?: ReadonlyArray<unknown> } | null)?.apps ?? [];
  const builds = apps
    .filter(
      (app): app is { versions?: ReadonlyArray<{ buildVersion?: unknown }> } =>
        (app as { bundleIdentifier?: unknown }).bundleIdentifier === bundleId,
    )
    .flatMap((app) => app.versions ?? [])
    .map((version) => Number.parseInt(String(version.buildVersion), 10))
    .filter(Number.isFinite);
  return Math.max(floor, ...builds) + 1;
}

export function ipaProblems(bundles: ReadonlyArray<IpaBundle>, expected: ExpectedIpa): string[] {
  const group = `group.${expected.prefix}`;
  const wanted = [
    { name: "ReactNitro.app", bundleId: expected.prefix, push: true },
    ...EXTENSIONS.map((extension) => ({
      name: extension.name,
      bundleId: `${expected.prefix}${extension.suffix}`,
      push: false,
    })),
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
    }
    const groups = found.entitlements["com.apple.security.application-groups"];
    if (!Array.isArray(groups) || !groups.includes(group))
      problems.push(`${target.name} is not in ${group}`);
    if (target.push && typeof found.entitlements["aps-environment"] !== "string")
      problems.push(`${target.name} cannot receive notifications`);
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
    return {
      path,
      bundleId: String(info.CFBundleIdentifier),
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

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const notesIndex = argv.indexOf("--notes");
  const notes = notesIndex === -1 ? undefined : argv[notesIndex + 1];
  if (!dryRun && !notes) throw new Error('Pass --notes "What changed", or --dry-run.');

  const appRoot = NodePath.resolve(import.meta.dirname, "..");
  const repoRoot = NodePath.resolve(appRoot, "../..");
  const prefix = process.env.T3_BUNDLE_ID_PREFIX ?? "net.genoslab.t3code";
  const team = process.env.APPLE_TEAM_ID ?? "9PLQMFXJH4";
  const sourceUrl = process.env.BAD_APPLE_SOURCE ?? "https://badapple.herta.genoslab.net/apps.json";
  const publishHost = process.env.BAD_APPLE_PUBLISH_HOST ?? "badapple-publish";
  const workDir = NodePath.join(appRoot, ".nitro", "bad-apple");
  NodeFS.mkdirSync(workDir, { recursive: true });

  const pbxproj = NodeFS.readFileSync(
    NodePath.join(appRoot, "ios/ReactNitro.xcodeproj/project.pbxproj"),
    "utf8",
  );
  const version = process.env.T3_MARKETING_VERSION ?? projectSetting(pbxproj, "MARKETING_VERSION");
  const source = await fetch(sourceUrl).then((response) => {
    if (!response.ok) throw new Error(`${sourceUrl} answered ${response.status}`);
    return response.json();
  });
  const build = String(
    nextBuildNumber(source, prefix, Number(projectSetting(pbxproj, "CURRENT_PROJECT_VERSION"))),
  );
  console.log(`Building ${prefix} ${version} (${build}) for team ${team}`);

  run("vp", ["run", "--filter", "@t3tools/mobile-nitro", "prepare:native"], { cwd: repoRoot });

  const archive = NodePath.join(workDir, "ReactNitro.xcarchive");
  NodeFS.rmSync(archive, { recursive: true, force: true });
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
      `APP_DISPLAY_NAME=${process.env.T3_DISPLAY_NAME ?? "T3 Code"}`,
      `MARKETING_VERSION=${version}`,
      `CURRENT_PROJECT_VERSION=${build}`,
    ],
    { cwd: repoRoot },
  );

  const staging = NodePath.join(workDir, "ipa");
  NodeFS.rmSync(staging, { recursive: true, force: true });
  NodeFS.mkdirSync(NodePath.join(staging, "Payload"), { recursive: true });
  run("ditto", [
    NodePath.join(archive, "Products/Applications/ReactNitro.app"),
    NodePath.join(staging, "Payload/ReactNitro.app"),
  ]);
  const ipa = NodePath.join(workDir, `T3Code-${version}-${build}.ipa`);
  NodeFS.rmSync(ipa, { force: true });
  run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", "Payload", ipa], { cwd: staging });

  const problems = ipaProblems(readIpa(ipa, workDir), { prefix, team, version, build });
  if (problems.length > 0) throw new Error(`The IPA is not shippable:\n${problems.join("\n")}`);
  console.log(`Verified ${ipa}`);
  if (dryRun) return;

  run("ssh", [publishHost, `sidestore-publish --notes ${shellQuote(notes!)}`], {
    stdio: [NodeFS.openSync(ipa, "r"), "inherit", "inherit"],
  });
  console.log(`Published ${prefix} ${version} (${build}) to Bad Apple`);
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
