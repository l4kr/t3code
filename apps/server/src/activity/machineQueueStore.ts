import type * as NodeSqlite from "node:sqlite";
import type { MachineQueueEntry, MachineQueueSnapshot } from "@t3tools/contracts";

export type QueueCommand =
  | { action: "snapshot" }
  | { action: "limit"; limit: number }
  | { action: "release"; owner: string; id?: string }
  | { action: "leave"; owner: string; id?: string }
  | { action: "renew"; owner: string; id: string }
  | {
      action: "acquire" | "join";
      id?: string;
      owner: string;
      exclusive?: boolean;
      request: Omit<MachineQueueEntry, "id" | "since">;
      booted: readonly string[];
    };

interface Ticket {
  owner: string;
  entry: MachineQueueEntry;
  active: boolean;
  expires: number;
}

export function transact(db: NodeSqlite.DatabaseSync, command: QueueCommand, now: number) {
  db.exec("PRAGMA busy_timeout=1000; BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, state TEXT NOT NULL)");
    const previous = db.prepare("SELECT state FROM queue WHERE id=1").get()?.state;
    const state: { limit: number; tickets: Ticket[]; devices?: Ticket[] } =
      typeof previous === "string" ? JSON.parse(previous) : { limit: 2, tickets: [] };
    state.tickets = state.tickets.filter((t) => t.expires > now);
    state.devices = (state.devices ?? []).filter((t) => t.expires > now);
    const tickets = state.tickets;
    const real = "request" in command && command.request.kind === "device";
    let current: Ticket | undefined;
    if (command.action === "limit") {
      if (!Number.isInteger(command.limit) || command.limit < 1 || command.limit > 16)
        throw new RangeError("Invalid simulator limit");
      state.limit = command.limit;
    } else if (command.action === "leave") {
      state.tickets = tickets.filter(
        (t) =>
          t.active ||
          t.owner !== command.owner ||
          (command.id !== undefined && t.entry.id !== command.id),
      );
    } else if (command.action === "release") {
      const kept = (t: Ticket) =>
        t.owner !== command.owner || (command.id !== undefined && t.entry.id !== command.id);
      state.tickets = tickets.filter(kept);
      state.devices = state.devices.filter(kept);
    } else if (command.action === "renew") {
      current = [...tickets, ...state.devices].find(
        (t) => t.owner === command.owner && t.entry.id === command.id && t.active,
      );
    } else if (real) {
      current = state.devices.find(
        (t) => t.owner === command.owner && (command.id === undefined || command.id === t.entry.id),
      );
      const taken =
        "exclusive" in command &&
        command.exclusive === true &&
        state.devices.some((t) => t.entry.deviceId === command.request.deviceId);
      if (!current && command.id === undefined && !taken) {
        current = {
          owner: command.owner,
          entry: {
            ...command.request,
            id: String(db.prepare("SELECT lower(hex(randomblob(16))) AS id").get()?.id),
            since: now,
          },
          active: true,
          expires: 0,
        };
        state.devices.push(current);
      }
    } else if (command.action === "acquire" || command.action === "join") {
      current = tickets.find(
        (t) => t.owner === command.owner && (command.id === undefined || command.id === t.entry.id),
      );
      if (!current && command.id === undefined) {
        current = {
          owner: command.owner,
          entry: {
            ...command.request,
            id: String(db.prepare("SELECT lower(hex(randomblob(16))) AS id").get()?.id),
            since: now,
          },
          active: false,
          expires: 0,
        };
        tickets.push(current);
      }
      const running = tickets.filter((t) => t.active);
      const held = (t: Ticket) =>
        t.entry.deviceId !== undefined &&
        running.some((r) => r.entry.deviceId === t.entry.deviceId);
      if (
        current &&
        command.action === "acquire" &&
        !current.active &&
        tickets.find((t) => !t.active && !held(t)) === current
      ) {
        const used = new Set(command.booted);
        for (const t of running) if (t.entry.deviceId) used.add(t.entry.deviceId);
        const device = current.entry.deviceId;
        current.active =
          current.entry.kind === "game"
            ? running.length === 0 && used.size === 0
            : device !== undefined &&
              running.length < state.limit &&
              !running.some((t) => t.entry.kind === "game" || t.entry.deviceId === device) &&
              (used.has(device) || used.size < state.limit);
      }
    }
    // A game's server keeps its place across a restart; a game held for hours cannot be retaken.
    if (current)
      current.expires =
        now + (current.entry.kind === "game" ? 300_000 : current.active ? 120_000 : 60_000);
    const serialized = JSON.stringify(state);
    if (serialized !== previous)
      db.prepare("INSERT OR REPLACE INTO queue VALUES(1,?)").run(serialized);
    const snapshot: MachineQueueSnapshot = {
      simulatorLimit: state.limit,
      active: state.tickets.filter((t) => t.active).map((t) => t.entry),
      waiting: state.tickets.filter((t) => !t.active).map((t) => t.entry),
      devices: state.devices.map((t) => t.entry),
    };
    db.exec("COMMIT");
    return {
      snapshot,
      id: current?.entry.id ?? null,
      position:
        current === undefined
          ? null
          : current.active
            ? 0
            : snapshot.waiting.indexOf(current.entry) + 1,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const hostQueueScript = (command: QueueCommand) => `
const dir = require("node:path").join(require("node:os").homedir(), ".t3");
require("node:fs").mkdirSync(dir, {recursive:true, mode:0o700});
const db = new (require("node:sqlite").DatabaseSync)(require("node:path").join(dir,"machine-queue.sqlite"));
const result = (${transact.toString()})(db,${JSON.stringify(command)},Date.now());
db.close();
process.stdout.write(JSON.stringify(result));
`;

// Lets a process outside T3 Code, such as a scheduled game run, hold the game slot agents queue
// for. It holds while its stdin stays open, or while `--pid` lives, and releases when it ends.
// It exits once its ticket is gone, so `release <name>` from elsewhere stops it.
export const gameSlotScript = `"use strict";
const transact = ${transact.toString()};
const path = require("node:path");
const dir = path.join(require("node:os").homedir(), ".t3");
require("node:fs").mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new (require("node:sqlite").DatabaseSync)(path.join(dir, "machine-queue.sqlite"));
const run = (command) => transact(db, command, Date.now());
const [verb, name, ...rest] = process.argv.slice(2);
const flag = (key) => (rest.includes(key) ? rest[rest.indexOf(key) + 1] : undefined);
if (verb === "status") {
  process.stdout.write(JSON.stringify(run({ action: "snapshot" }).snapshot) + "\\n");
  process.exit(0);
}
if (!["hold", "release"].includes(verb) || !name) {
  process.stderr.write("Usage: node game-slot.cjs hold|release <name> [--title <title>] [--pid <pid>] | status\\n");
  process.exit(2);
}
const owner = JSON.stringify(["game", "script", name]);
if (verb === "release") {
  run({ action: "release", owner });
  process.exit(0);
}
const request = { kind: "game", environmentId: "script", threadId: "script:" + name, title: flag("--title") || name };
const watched = Number(flag("--pid")) || undefined;
let id;
let held = false;
let said;
let beats = 0;
const say = (status, position) => {
  const line = JSON.stringify({ status, position, ...(held ? { leaseId: id } : {}) });
  if (line !== said) process.stdout.write((said = line) + "\\n");
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const stop = () => {
  try {
    run({ action: "release", owner, ...(id ? { id } : {}) });
  } finally {
    held = false;
    say("released", 0);
    process.exit(0);
  }
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
process.stdout.on("error", () => {});
if (watched === undefined) {
  process.stdin.on("end", stop);
  process.stdin.on("error", stop);
  process.stdin.resume();
}
const tick = () => {
  if (watched !== undefined && !alive(watched)) return stop();
  try {
    if (held) {
      if (++beats % 10 !== 0) return;
      if (run({ action: "renew", owner, id }).position === 0) return;
      held = false;
    }
    const result = run({ action: "acquire", owner, request, booted: [], ...(id ? { id } : {}) });
    if (result.id === null) return stop();
    id = result.id;
    held = result.position === 0;
    say(held ? "granted" : "waiting", result.position);
  } catch (error) {
    process.stderr.write(String(error) + "\\n");
  }
};
tick();
setInterval(tick, 2000);
`;
