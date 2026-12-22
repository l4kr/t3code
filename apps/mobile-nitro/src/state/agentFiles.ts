import { createAgentFileEnvironmentAtoms } from "@t3tools/client-runtime/state/agentFiles";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { serverEnvironment } from "./server.ts";

export const agentFileEnvironment = createAgentFileEnvironmentAtoms(
  connectionAtomRuntime,
  serverEnvironment.settingsValueAtom,
);
