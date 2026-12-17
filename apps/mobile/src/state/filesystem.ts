import {
  createFilesystemEnvironmentAtoms,
  threadToolChanges,
} from "@t3tools/client-runtime/state/filesystem";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadDetails, environmentThreadShells } from "./threads";

export const filesystemEnvironment = createFilesystemEnvironmentAtoms(
  connectionAtomRuntime,
  (ref, tool) => threadToolChanges(environmentThreadDetails, environmentThreadShells, ref, tool),
);
