import { createStorageMapEnvironmentAtoms } from "@t3tools/client-runtime/state/storageMap";

import { connectionAtomRuntime } from "../connection/runtime";

export const storageMapEnvironment = createStorageMapEnvironmentAtoms(connectionAtomRuntime);
