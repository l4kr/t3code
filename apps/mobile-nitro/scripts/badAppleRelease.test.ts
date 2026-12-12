// oxlint-disable effecttsgo/node-builtin-import -- reads the Swift sources it guards.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { ipaProblems, nextBuildNumber, type IpaBundle } from "./badAppleRelease.ts";

const prefix = "net.genoslab.t3code";
const team = "9PLQMFXJH4";
const expected = { prefix, team, version: "1.0.0", build: "12" };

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
      "aps-environment": "development",
    },
  }),
  bundle({
    path: "Payload/ReactNitro.app/PlugIns/ReactNitroShare.appex",
    bundleId: `${prefix}.share`,
  }),
  bundle({
    path: "Payload/ReactNitro.app/PlugIns/ReactNitroWidgets.appex",
    bundleId: `${prefix}.widget`,
  }),
];

describe("shipping a new version makes Update appear in SideStore", () => {
  it("numbers the build after the newest one Bad Apple serves", () => {
    const source = {
      apps: [
        { bundleIdentifier: "net.genoslab.synthamp", versions: [{ buildVersion: "90" }] },
        {
          bundleIdentifier: prefix,
          versions: [{ buildVersion: "11" }, { buildVersion: "9" }],
        },
      ],
    };
    expect(nextBuildNumber(source, prefix, 1)).toBe(12);
  });

  it("starts above the build the project already carries when Bad Apple has none", () => {
    expect(nextBuildNumber({ apps: [] }, prefix, 47)).toBe(48);
  });
});

describe("the Bad Apple install keeps notifications, the share extension and the widget", () => {
  it("accepts an IPA signed by the team with every bundle in the shared group", () => {
    expect(ipaProblems(signedIpa(), expected)).toEqual([]);
  });

  it("refuses an IPA whose extension lost the shared group", () => {
    const ipa = signedIpa();
    ipa[2] = bundle({
      path: "Payload/ReactNitro.app/PlugIns/ReactNitroWidgets.appex",
      bundleId: `${prefix}.widget`,
      entitlements: {},
    });
    expect(ipaProblems(ipa, expected)).toEqual([
      "ReactNitroWidgets.appex is not in group.net.genoslab.t3code",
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
      "ReactNitro.app is com.t3tools.nitrotrial, not net.genoslab.t3code",
      "ReactNitro.app is signed for ARK85ZXQ4Z, not 9PLQMFXJH4",
      "ReactNitroShare.appex is com.t3tools.nitrotrial.share, not net.genoslab.t3code.share",
      "ReactNitroWidgets.appex is com.t3tools.nitrotrial.widget, not net.genoslab.t3code.widget",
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
