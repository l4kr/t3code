import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export type ThreadProcessSource = "agent" | "terminal";

export interface ThreadProcessRoot {
  readonly threadId: string;
  readonly pid: number;
  readonly source: ThreadProcessSource;
}

export interface ThreadProcessesSnapshot {
  readonly rootsByPid: ReadonlyMap<number, ThreadProcessRoot>;
  readonly sharedPids: ReadonlySet<number>;
}

export interface ThreadProcessesShape {
  readonly register: (input: ThreadProcessRoot) => () => void;
  readonly registerShared: (pid: number) => () => void;
  readonly snapshot: () => ThreadProcessesSnapshot;
}

const NOOP = () => {};

const EMPTY_SNAPSHOT: ThreadProcessesSnapshot = {
  rootsByPid: new Map(),
  sharedPids: new Set(),
};

function isValidPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0;
}

export function makeThreadProcesses(): ThreadProcessesShape {
  const roots = new Map<number, { readonly token: symbol; readonly root: ThreadProcessRoot }>();
  const shared = new Map<number, Set<symbol>>();

  const register: ThreadProcessesShape["register"] = (input) => {
    if (!isValidPid(input.pid) || input.threadId.trim().length === 0) return NOOP;
    const token = Symbol("thread-process");
    roots.set(input.pid, {
      token,
      root: {
        threadId: input.threadId.trim(),
        pid: input.pid,
        source: input.source,
      },
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (roots.get(input.pid)?.token === token) {
        roots.delete(input.pid);
      }
    };
  };

  const registerShared: ThreadProcessesShape["registerShared"] = (pid) => {
    if (!isValidPid(pid)) return NOOP;
    const token = Symbol("shared-provider-process");
    const tokens = shared.get(pid) ?? new Set<symbol>();
    tokens.add(token);
    shared.set(pid, tokens);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const existing = shared.get(pid);
      if (!existing) return;
      existing.delete(token);
      if (existing.size === 0) shared.delete(pid);
    };
  };

  const snapshot: ThreadProcessesShape["snapshot"] = () => {
    const rootsByPid = new Map<number, ThreadProcessRoot>();
    for (const [pid, entry] of roots) {
      rootsByPid.set(pid, entry.root);
    }
    return {
      rootsByPid,
      sharedPids: new Set(shared.keys()),
    };
  };

  return { register, registerShared, snapshot };
}

export const ThreadProcesses = Context.Reference<ThreadProcessesShape>(
  "@t3tools/shared/ThreadProcesses",
  {
    defaultValue: () => ({
      register: () => NOOP,
      registerShared: () => NOOP,
      snapshot: () => EMPTY_SNAPSHOT,
    }),
  },
);

export const layer = Layer.sync(ThreadProcesses, makeThreadProcesses);
