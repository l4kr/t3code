import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  SshConnectionProfile,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import { makePullRequestRoutingPermissions } from "../connection/pullRequestRoutingPermissions.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  catalogRoutes,
  lastConnectedRoutesFromCatalog,
  setRoutesInCatalog,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog,
  setLastConnectedRouteInCatalog,
} from "./storageDocument.ts";

const decodeConnectionCatalogDocument = Schema.decodeUnknownEffect(ConnectionCatalogDocument);

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const decodeCatalogDocument = Schema.decodeUnknownSync(ConnectionCatalogDocument);
const encodeCatalogDocument = Schema.encodeSync(ConnectionCatalogDocument);
const encodeTarget = Schema.encodeSync(BearerConnectionTarget);
const encodeProfile = Schema.encodeSync(BearerConnectionProfile);
const encodeCredential = Schema.encodeSync(BearerConnectionCredential);

const BEARER_TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "bearer-1",
});
const BEARER_PROFILE = new BearerConnectionProfile({
  connectionId: BEARER_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: BEARER_TARGET.label,
  httpBaseUrl: "https://remote.example.test",
  wsBaseUrl: "wss://remote.example.test",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});
describe("ConnectionCatalogDocument", () => {
  it.effect("persists explicit GitHub trust and forgets it when a connection is removed", () =>
    Effect.gen(function* () {
      let document = EMPTY_CONNECTION_CATALOG_DOCUMENT;
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      const storage = {
        read: Effect.sync(() => document.githubRoutingPermissions ?? []),
        write: (githubRoutingPermissions: NonNullable<typeof document.githubRoutingPermissions>) =>
          Effect.gen(function* () {
            document = yield* decodeConnectionCatalogDocument({
              ...document,
              githubRoutingPermissions,
            }).pipe(Effect.orDie);
          }),
      };
      const permissions = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* permissions.get(entry)).toBe("off");
      yield* permissions.set(entry, "read");
      const restarted = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* restarted.get(entry)).toBe("read");

      const changedEndpoint = {
        ...entry,
        profile: Option.some(
          new BearerConnectionProfile({
            ...BEARER_PROFILE,
            httpBaseUrl: "https://different.example.test",
          }),
        ),
      };
      expect(yield* restarted.get(changedEndpoint)).toBe("off");
      expect(
        yield* restarted.get({
          ...entry,
          profile: Option.some(
            new BearerConnectionProfile({
              ...BEARER_PROFILE,
              wsBaseUrl: "wss://different.example.test",
            }),
          ),
        }),
      ).toBe("off");
      yield* restarted.set(entry, "read-write");
      expect(yield* restarted.get(entry)).toBe("read-write");
      yield* restarted.forget(ENVIRONMENT_ID);
      expect(yield* restarted.get(entry)).toBe("off");
      const afterRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterRemoval.get(entry)).toBe("off");

      yield* permissions.set(entry, "read");
      document = removeConnectionFromCatalog(document, ENVIRONMENT_ID);
      const afterCatalogRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterCatalogRemoval.get(entry)).toBe("off");
    }),
  );

  it.effect("requires explicit trust for primary and SSH connections independently", () =>
    Effect.gen(function* () {
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () => Effect.void,
      });
      const entries = [
        {
          target: new PrimaryConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "Local",
            httpBaseUrl: "http://localhost:3000",
            wsBaseUrl: "ws://localhost:3000",
          }),
          profile: Option.none(),
          enabled: true,
        },
        {
          enabled: true,
          target: new SshConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "SSH",
            connectionId: "ssh-1",
          }),
          profile: Option.some(
            new SshConnectionProfile({
              environmentId: ENVIRONMENT_ID,
              label: "SSH",
              connectionId: "ssh-1",
              target: { alias: "work", hostname: "work.example.test", username: "maria", port: 22 },
            }),
          ),
        },
      ];
      for (const entry of entries) {
        expect(yield* permissions.get(entry)).toBe("off");
        yield* permissions.set(entry, "read");
        expect(yield* permissions.get(entry)).toBe("read");
        yield* permissions.set(entry, "off");
        expect(yield* permissions.get(entry)).toBe("off");
      }
    }),
  );

  it("removes every catalog record owned by an explicit disconnect", () => {
    const registration = new BearerConnectionRegistration({
      target: BEARER_TARGET,
      profile: BEARER_PROFILE,
      credential: BEARER_CREDENTIAL,
    });
    const registered = registerConnectionInCatalog(EMPTY_CONNECTION_CATALOG_DOCUMENT, registration);

    expect(removeConnectionFromCatalog(registered, ENVIRONMENT_ID)).toEqual(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
    );
  });

  it("decodes a document written before the disabled list existed", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [],
      profiles: [],
      credentials: [],
    });

    expect(decoded.disabledEnvironmentIds).toEqual([]);
    expect(decoded.pinnedEnvironmentIds).toEqual([]);
  });

  it("loads a document that still holds T3 Connect environments, dropping only their records", () => {
    const relayOnly = EnvironmentId.make("environment-relay");
    const learned = new BearerConnectionTarget({
      environmentId: relayOnly,
      label: "Relay",
      connectionId: "learned-1",
    });
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [
        encodeTarget(BEARER_TARGET),
        { _tag: "RelayConnectionTarget", environmentId: ENVIRONMENT_ID, label: "Remote" },
        { _tag: "RelayConnectionTarget", environmentId: relayOnly, label: "Relay" },
        encodeTarget(learned),
      ],
      profiles: [
        { ...encodeProfile(BEARER_PROFILE), pairedOver: "t3-connect" },
        {
          ...encodeProfile(
            new BearerConnectionProfile({
              connectionId: learned.connectionId,
              environmentId: relayOnly,
              label: "Relay",
              httpBaseUrl: "http://192.168.1.10:3773/",
              wsBaseUrl: "ws://192.168.1.10:3773/",
              learned: true,
            }),
          ),
          authorization: "t3-connect",
        },
      ],
      credentials: [
        {
          connectionId: BEARER_TARGET.connectionId,
          credential: encodeCredential(BEARER_CREDENTIAL),
        },
      ],
      remoteDpopTokens: [{ environmentId: relayOnly, accessToken: "relay-token" }],
      removedEnvironmentIds: [relayOnly],
      disabledEnvironmentIds: [ENVIRONMENT_ID, relayOnly],
    });

    expect(decoded.targets).toEqual([BEARER_TARGET]);
    expect(decoded.profiles).toEqual([BEARER_PROFILE]);
    expect(decoded.credentials).toHaveLength(1);
    expect(decoded.disabledEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(encodeCatalogDocument(decoded).remoteDpopTokens).toEqual([]);
  });

  it("pins saved and platform environments without touching records, and clears pin on removal", () => {
    const platformId = EnvironmentId.make("platform-1");
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const pinned = setConnectionPinnedInCatalog(registered, ENVIRONMENT_ID, true);
    expect(pinned.pinnedEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(pinned.targets).toEqual(registered.targets);
    expect(pinned.credentials).toEqual(registered.credentials);
    expect(setConnectionPinnedInCatalog(pinned, ENVIRONMENT_ID, true)).toBe(pinned);

    const withPlatform = setConnectionPinnedInCatalog(pinned, platformId, true);
    expect(withPlatform.pinnedEnvironmentIds).toEqual([ENVIRONMENT_ID, platformId]);

    expect(
      setConnectionPinnedInCatalog(withPlatform, platformId, false).pinnedEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(
      registerConnectionInCatalog(
        pinned,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).pinnedEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(withPlatform, ENVIRONMENT_ID).pinnedEnvironmentIds).toEqual([
      platformId,
    ]);
  });

  it("switches a saved environment off and back on without touching its records", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const disabled = setConnectionEnabledInCatalog(registered, ENVIRONMENT_ID, false);
    expect(disabled.disabledEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(disabled.targets).toEqual(registered.targets);
    expect(disabled.credentials).toEqual(registered.credentials);
    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, false).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);

    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, true).disabledEnvironmentIds,
    ).toEqual([]);
    expect(
      registerConnectionInCatalog(
        disabled,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(disabled, ENVIRONMENT_ID).disabledEnvironmentIds).toEqual(
      [],
    );
  });

  it("keeps every route of an environment and drops only a removed route's records", () => {
    const lanTarget = new BearerConnectionTarget({ ...BEARER_TARGET, connectionId: "bearer-lan" });
    const withBearer = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );
    const withLan = registerConnectionInCatalog(
      withBearer,
      new BearerConnectionRegistration({
        target: lanTarget,
        profile: new BearerConnectionProfile({
          ...BEARER_PROFILE,
          connectionId: lanTarget.connectionId,
          httpBaseUrl: "http://192.168.1.10:3773",
          wsBaseUrl: "ws://192.168.1.10:3773",
        }),
        credential: BEARER_CREDENTIAL,
      }),
      [lanTarget, BEARER_TARGET],
    );
    expect(catalogRoutes(withLan, ENVIRONMENT_ID)).toEqual([lanTarget, BEARER_TARGET]);
    expect(withLan.credentials).toHaveLength(2);

    const lanOnly = setRoutesInCatalog(withLan, ENVIRONMENT_ID, [lanTarget]);
    expect(lanOnly.targets).toEqual([lanTarget]);
    expect(lanOnly.profiles.map((profile) => profile.connectionId)).toEqual([
      lanTarget.connectionId,
    ]);
    expect(lanOnly.credentials.map((credential) => credential.connectionId)).toEqual([
      lanTarget.connectionId,
    ]);
  });

  it("remembers the last connected route and prunes it when removed or cleared", () => {
    const lanTarget = new BearerConnectionTarget({ ...BEARER_TARGET, connectionId: "bearer-lan" });
    const withRoutes = registerConnectionInCatalog(
      registerConnectionInCatalog(
        EMPTY_CONNECTION_CATALOG_DOCUMENT,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ),
      new BearerConnectionRegistration({
        target: lanTarget,
        profile: new BearerConnectionProfile({
          ...BEARER_PROFILE,
          connectionId: lanTarget.connectionId,
          httpBaseUrl: "http://192.168.1.10:3773",
          wsBaseUrl: "ws://192.168.1.10:3773",
        }),
        credential: BEARER_CREDENTIAL,
      }),
      [BEARER_TARGET, lanTarget],
    );

    const remembered = setLastConnectedRouteInCatalog(
      withRoutes,
      ENVIRONMENT_ID,
      lanTarget.connectionId,
    );
    expect(lastConnectedRoutesFromCatalog(remembered).get(ENVIRONMENT_ID)).toBe(
      lanTarget.connectionId,
    );
    expect(setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, lanTarget.connectionId)).toBe(
      remembered,
    );
    expect(setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, "missing-route")).toBe(
      remembered,
    );

    expect(
      lastConnectedRoutesFromCatalog(
        setRoutesInCatalog(remembered, ENVIRONMENT_ID, [lanTarget]),
      ).get(ENVIRONMENT_ID),
    ).toBe(lanTarget.connectionId);
    expect(
      lastConnectedRoutesFromCatalog(
        setRoutesInCatalog(remembered, ENVIRONMENT_ID, [BEARER_TARGET]),
      ).get(ENVIRONMENT_ID),
    ).toBeUndefined();

    expect(
      lastConnectedRoutesFromCatalog(
        setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, null),
      ).get(ENVIRONMENT_ID),
    ).toBeUndefined();
    expect(
      lastConnectedRoutesFromCatalog(removeConnectionFromCatalog(remembered, ENVIRONMENT_ID)).get(
        ENVIRONMENT_ID,
      ),
    ).toBeUndefined();
  });
});
