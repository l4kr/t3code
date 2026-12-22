import { createAgentFileEnvironmentAtoms } from "@t3tools/client-runtime/state/agentFiles";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const agentFileEnvironment = createAgentFileEnvironmentAtoms(
  connectionAtomRuntime,
  serverEnvironment.settingsValueAtom,
);
