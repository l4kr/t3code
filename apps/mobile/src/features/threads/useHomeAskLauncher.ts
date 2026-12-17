import { useRef } from "react";
import { useStableCallback } from "../../lib/useStableCallback";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import type { EnvironmentId, ServerConfig, ModelSelection } from "@t3tools/contracts";
import { askFromHome, askHosts, type HomeAsk } from "./workspaceAsk";

export function useHomeAskLauncher(
  options: Omit<HomeAsk, "focused" | "lock" | "hosts" | "model"> & {
    visible: boolean;
    environments: readonly WorkspaceEnvironment[];
    canOperate: (id: EnvironmentId) => boolean;
    config: (id: EnvironmentId) => ServerConfig | null;
    defaultModel: (config: ServerConfig, project: null) => ModelSelection | null;
    offline: () => void;
  },
) {
  const lock = useRef(false);
  const latest = useStableCallback(() => (options.visible ? options : null));
  const start = useStableCallback((query?: unknown) => {
    const input = latest();
    if (!input || lock.current) return;
    const available = (id: EnvironmentId) => {
      const state = latest();
      const host = state?.environments.find((item) => item.environmentId === id && item.isEnabled);
      return (
        state?.canOperate(id) &&
        availableScratchWorkspaceRoot(host?.connectionState, state.config(id)) !== null
      );
    };
    const hosts = askHosts(input.environments, (id) => Boolean(available(id)));
    if (!hosts.length) {
      input.offline();
      return;
    }
    askFromHome({
      ...input,
      query: typeof query === "string" ? query : input.query,
      hosts,
      lock,
      model: (id) => {
        const config = available(id) ? input.config(id) : null;
        return config ? input.defaultModel(config, null) : null;
      },
      focused: () => latest() !== null,
    });
  });
  return options.environments.some(
    (host) =>
      host.isEnabled &&
      host.connectionState === "connected" &&
      options.canOperate(host.environmentId),
  )
    ? start
    : undefined;
}
