// oxlint-disable effecttsgo/node-builtin-import -- reads the Swift sources it guards.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { buildNumber, ipaProblems, type IpaBundle } from "./iosRelease.ts";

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
  entitlements: {
    "com.apple.security.application-groups": [`group.${prefix}`],
  },
  ...overrides,
});

const signedIpa = (): IpaBundle[] => [
  bundle({
    path: "Payload/ReactNitro.app",
    bundleId: prefix,
    entitlements: {
      "keychain-access-groups": [`${team}.${prefix}`],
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
      entitlements: {
        "keychain-access-groups": [`${team}.${prefix}`],
        "com.apple.security.application-groups": [`group.${prefix}`],
      },
    });
    expect(ipaProblems(ipa, expected)).toEqual(["ReactNitro.app cannot receive notifications"]);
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
        "keychain-access-groups": ["ARK85ZXQ4Z.com.t3tools.nitrotrial"],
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
