import type { EnvironmentRpcInput } from "@t3tools/client-runtime/rpc";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";

const registerDeviceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:direct-push:register-device",
  tag: WS_METHODS.pushDevicesRegister,
});

const unregisterDeviceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:direct-push:unregister-device",
  tag: WS_METHODS.pushDevicesUnregister,
});

const registerLiveActivityCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:direct-push:register-live-activity",
  tag: WS_METHODS.pushDevicesRegisterLiveActivity,
});

export type DirectPushRegistration = EnvironmentRpcInput<typeof WS_METHODS.pushDevicesRegister>;

export const directPushEnvironmentIdsAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  return [...catalog.entries.keys()].filter(
    (environmentId) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.directPush ===
      true,
  );
}).pipe(Atom.keepAlive, Atom.withLabel("nitro:direct-push-environments"));

const acceptedDevices = new Map<EnvironmentId, string>();
const acceptedActivityTokens = new Map<EnvironmentId, string>();
const removingEnvironments = new Set<EnvironmentId>();

function registrableEnvironmentIds(): EnvironmentId[] {
  return appAtomRegistry
    .get(directPushEnvironmentIdsAtom)
    .filter((environmentId) => !removingEnvironments.has(environmentId));
}

export function hasDirectPush(environmentId?: EnvironmentId): boolean {
  const ids = appAtomRegistry.get(directPushEnvironmentIdsAtom);
  return environmentId === undefined ? ids.length > 0 : ids.includes(environmentId);
}

export async function registerDeviceWithEnvironments(
  payload: DirectPushRegistration,
  options: { readonly force?: boolean } = {},
): Promise<boolean> {
  const signature = JSON.stringify(payload);
  const results = await Promise.all(
    registrableEnvironmentIds().map(async (environmentId) => {
      if (!options.force && acceptedDevices.get(environmentId) === signature) return true;
      const result = await runAtomCommand(appAtomRegistry, registerDeviceCommand, {
        environmentId,
        input: payload,
      });
      if (result._tag !== "Success" || removingEnvironments.has(environmentId)) return false;
      acceptedDevices.set(environmentId, signature);
      acceptedActivityTokens.delete(environmentId);
      return true;
    }),
  );
  return results.some(Boolean);
}

export async function registerLiveActivityWithEnvironments(
  deviceId: string,
  activityPushToken: string,
): Promise<boolean> {
  const results = await Promise.all(
    registrableEnvironmentIds().map(async (environmentId) => {
      if (!acceptedDevices.has(environmentId)) return false;
      if (acceptedActivityTokens.get(environmentId) === activityPushToken) return true;
      const result = await runAtomCommand(appAtomRegistry, registerLiveActivityCommand, {
        environmentId,
        input: { deviceId, activityPushToken },
      });
      if (result._tag !== "Success" || removingEnvironments.has(environmentId)) return false;
      acceptedActivityTokens.set(environmentId, activityPushToken);
      return true;
    }),
  );
  return results.some(Boolean);
}

export async function removeDirectPushEnvironment<T>(
  environmentId: EnvironmentId,
  deviceId: string | null,
  remove: () => Promise<T>,
): Promise<T> {
  removingEnvironments.add(environmentId);
  try {
    if (deviceId && hasDirectPush(environmentId)) {
      await Promise.race([
        runAtomCommand(appAtomRegistry, unregisterDeviceCommand, {
          environmentId,
          input: { deviceId },
        }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 3_000)),
      ]);
    }
    return await remove();
  } finally {
    acceptedDevices.delete(environmentId);
    acceptedActivityTokens.delete(environmentId);
    removingEnvironments.delete(environmentId);
  }
}
