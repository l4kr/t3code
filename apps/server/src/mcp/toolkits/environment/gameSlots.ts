import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as GameSlots from "../../../activity/GameSlots.ts";
import * as MachineQueue from "../../../activity/MachineQueue.ts";
import * as ServerConfig from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { forkParked } from "../../../serverActivation.ts";
import type * as McpInvocationContext from "../../McpInvocationContext.ts";
import { gameSlotTool } from "./tools.ts";

const scopeOf = (
  caller: GameSlots.GameSlotCaller,
): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: caller.environmentId,
  requestNamespace: caller.requestNamespace,
  thread: {
    threadId: caller.threadId,
    providerSessionId: caller.providerSessionId,
    providerInstanceId: caller.providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  ...(caller.linkedEnvironments === undefined
    ? {}
    : { linkedEnvironments: caller.linkedEnvironments }),
});

export const layer = Layer.effect(
  GameSlots.GameSlots,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const queue = yield* MachineQueue.MachineQueue;
    const peers = yield* PeerForwarding.PeerForwarding;
    const engine = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const file = path.join(config.stateDir, "game-slots.json");
    const slots = yield* GameSlots.make({
      load: Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return undefined;
        return yield* fs.readFileString(file);
      }),
      save: (text) =>
        fs
          .writeFileString(`${file}.tmp`, text)
          .pipe(Effect.andThen(fs.rename(`${file}.tmp`, file))),
      local: (caller, params) =>
        queue.game(
          { environmentId: caller.environmentId, threadId: caller.threadId, title: caller.title },
          "local",
          params,
        ),
      remote: (caller, target, params) =>
        peers.call(scopeOf(caller), gameSlotTool, target, {
          environmentId: target,
          action: params.action,
          ...(params.leaseId === undefined ? {} : { leaseId: params.leaseId }),
        }),
      getThreadShell: projections.getThreadShell,
      dispatch: engine.dispatch,
    });
    yield* forkParked(slots.resume);
    return slots;
  }),
);
