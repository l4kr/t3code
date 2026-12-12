// oxlint-disable effecttsgo/node-builtin-import -- reads the Swift sources it guards.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  buildNumber,
  dsymZipProblems,
  ipaProblems,
  releaseAssets,
  releaseVersion,
  type IpaBundle,
} from "./iosRelease.ts";

const prefix = "com.l4kr.t3code";
const team = "9PLQMFXJH4";
const expected = {
  prefix,
  team,
  version: "1.0.0",
  build: "12",
  suffixes: { share: "sharing", widget: "widgets" },
};

const bundle = (
  overrides: Partial<IpaBundle> & Pick<IpaBundle, "path" | "bundleId">,
): IpaBundle => ({
  version: "1.0.0",
  build: "12",
  urlSchemes: [],
  entitlements: {
    "com.apple.security.application-groups": [`group.${prefix}`],
  },
  ...overrides,
});

const signedIpa = (): IpaBundle[] => [
  bundle({
    path: "Payload/ReactNitro.app",
    bundleId: prefix,
    urlSchemes: ["t3nitro", "l4kr-t3code"],
    entitlements: {
      "keychain-access-groups": [`${team}.${prefix}`, `${team}.net.genoslab.l4kr`],
      "com.apple.security.application-groups": [`group.${prefix}`],
      "aps-environment": "production",
    },
  }),
  bundle({
    path: "Payload/ReactNitro.app/PlugIns/ReactNitroShare.appex",
    bundleId: `${prefix}.sharing`,
  }),
  bundle({
    path: "Payload/ReactNitro.app/PlugIns/ReactNitroWidgets.appex",
    bundleId: `${prefix}.widgets`,
  }),
];

describe("each release installs as an update", () => {
  it("numbers the build from the UTC time so every release is newer", () => {
    expect(buildNumber(new Date("2026-12-12T21:07:05Z"))).toBe("20261212.210705");
    expect(buildNumber(new Date("2026-12-13T00:00:09Z"))).toBe("20261213.9");
  });

  it("shows the release's version, which iOS needs as plain numbers", () => {
    expect(releaseVersion("v0.1.16-l4kr.3")).toBe("0.1.16");
    expect(releaseVersion("v1.2.0")).toBe("1.2.0");
    expect(() => releaseVersion("nightly")).toThrow("nightly is not a vX.Y.Z release tag");
  });
});

describe("l4krtools finds the IPA and its debug symbols on the release", () => {
  it("names the assets the way the l4krtools catalog looks for them", () => {
    const assets = releaseAssets("0.1.16");
    expect(assets).toEqual({
      ipa: "T3-Code-0.1.16-iOS.ipa",
      dsyms: "T3-Code-0.1.16-iOS-dSYMs.zip",
    });
    expect(assets.ipa).toMatch(/^T3-Code-.+-iOS\.ipa$/);
    expect(assets.dsyms).toMatch(/^T3-Code-.+-iOS-dSYMs\.zip$/);
  });

  it("puts every dSYM at the top of the zip", () => {
    const dsyms = [
      "ReactNitro.app.dSYM/Contents/Info.plist",
      "ReactNitro.app.dSYM/Contents/Resources/DWARF/ReactNitro",
      "ReactNitroShare.appex.dSYM/Contents/Info.plist",
    ];
    expect(dsymZipProblems(dsyms)).toEqual([]);
    expect(dsymZipProblems([...dsyms, "._ReactNitro.app.dSYM"])).toEqual([
      "._ReactNitro.app.dSYM is not a dSYM",
    ]);
    expect(dsymZipProblems(dsyms.map((entry) => `dSYMs/${entry}`))).toEqual([
      "dSYMs is not a dSYM",
      "ReactNitro.app.dSYM is missing",
    ]);
  });
});

describe("the ad hoc install keeps notifications, the share extension and the widget", () => {
  it("accepts an IPA signed by the team with every bundle in the shared group", () => {
    expect(ipaProblems(signedIpa(), expected)).toEqual([]);
  });

  it("refuses an IPA whose extension lost the shared group", () => {
    const ipa = signedIpa();
    ipa[2] = bundle({
      path: "Payload/ReactNitro.app/PlugIns/ReactNitroWidgets.appex",
      bundleId: `${prefix}.widgets`,
      entitlements: {},
    });
    expect(ipaProblems(ipa, expected)).toEqual([
      "ReactNitroWidgets.appex is not in group.com.l4kr.t3code",
    ]);
  });

  it("refuses an IPA without the push entitlement", () => {
    const ipa = signedIpa();
    ipa[0] = bundle({
      path: "Payload/ReactNitro.app",
      bundleId: prefix,
      urlSchemes: ["l4kr-t3code"],
      entitlements: {
        "keychain-access-groups": [`${team}.${prefix}`, `${team}.net.genoslab.l4kr`],
        "com.apple.security.application-groups": [`group.${prefix}`],
      },
    });
    expect(ipaProblems(ipa, expected)).toEqual(["ReactNitro.app cannot receive notifications"]);
  });

  it("refuses an IPA that can't share its version and device with l4krtools", () => {
    const ipa = signedIpa();
    ipa[0] = {
      ...ipa[0]!,
      urlSchemes: ["t3nitro"],
      entitlements: {
        ...ipa[0]!.entitlements,
        "keychain-access-groups": [`${team}.net.genoslab.l4kr`, `${team}.${prefix}`],
      },
    };
    expect(ipaProblems(ipa, expected)).toEqual([
      `ReactNitro.app keychain groups are ${team}.net.genoslab.l4kr, ${team}.${prefix}, not ${team}.${prefix}, ${team}.net.genoslab.l4kr`,
      "ReactNitro.app doesn't open l4kr-t3code links",
    ]);
  });

  it("refuses an IPA whose notifications would go to the sandbox", () => {
    const ipa = signedIpa();
    ipa[0] = {
      ...ipa[0]!,
      entitlements: { ...ipa[0]!.entitlements, "aps-environment": "development" },
    };
    expect(ipaProblems(ipa, expected)).toEqual([
      "ReactNitro.app sends notifications to development, not production",
    ]);
  });

  it("refuses an IPA signed by another team or under the upstream bundle IDs", () => {
    const ipa = signedIpa().map((entry) => ({
      ...entry,
      bundleId: entry.bundleId.replace(prefix, "com.t3tools.nitrotrial"),
    }));
    ipa[0] = {
      ...ipa[0]!,
      entitlements: {
        ...ipa[0]!.entitlements,
        "keychain-access-groups": [
          "ARK85ZXQ4Z.com.t3tools.nitrotrial",
          "ARK85ZXQ4Z.net.genoslab.l4kr",
        ],
      },
    };
    expect(ipaProblems(ipa, expected)).toEqual([
      "ReactNitro.app is com.t3tools.nitrotrial, not com.l4kr.t3code",
      "ReactNitro.app is signed for ARK85ZXQ4Z, not 9PLQMFXJH4",
      "ReactNitroShare.appex is com.t3tools.nitrotrial.sharing, not com.l4kr.t3code.sharing",
      "ReactNitroWidgets.appex is com.t3tools.nitrotrial.widgets, not com.l4kr.t3code.widgets",
    ]);
  });

  it("refuses an IPA missing an extension or carrying the wrong version", () => {
    const ipa = signedIpa().slice(0, 2);
    ipa[1] = { ...ipa[1]!, build: "11" };
    expect(ipaProblems(ipa, expected)).toEqual([
      "ReactNitroShare.appex is build 1.0.0 (11), not 1.0.0 (12)",
      "ReactNitroWidgets.appex is missing",
    ]);
  });
});

describe("app identity", () => {
  it("resolves the App Group the same way in the app, share extension and widget", () => {
    const read = (path: string) =>
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", path), "utf8");
    const app = read("Modules/T3Platform/ios/T3AppIdentity.swift");
    expect(read("ios/ReactNitroShare/T3AppIdentity.swift")).toBe(app);
    expect(read("ios/ReactNitroWidgets/T3AppIdentity.swift")).toBe(app);
  });
});
