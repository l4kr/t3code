import { WS_METHODS } from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  acknowledgeRpcRequest,
  subscribeSlowRpcAckRequests,
  trackRpcRequestSent,
} from "./requestLatencyState";

let warnings: Array<ReadonlyArray<string>>;
let unsubscribe: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  warnings = [];
  unsubscribe = subscribeSlowRpcAckRequests((requests) => {
    warnings.push(requests.map((request) => request.requestId));
  });
});

afterEach(() => {
  unsubscribe();
  vi.useRealTimers();
});

it("stays quiet about a request a busy machine answers within a minute", () => {
  trackRpcRequestSent("busy", WS_METHODS.vcsListRefs);
  vi.advanceTimersByTime(59_000);
  acknowledgeRpcRequest("busy");
  vi.advanceTimersByTime(300_000);

  expect(warnings).toEqual([]);
});

it("warns about a stuck request and clears the warning once it answers", () => {
  trackRpcRequestSent("stuck", WS_METHODS.vcsListRefs);
  vi.advanceTimersByTime(60_000);
  acknowledgeRpcRequest("stuck");

  expect(warnings).toEqual([["stuck"], []]);
});

it("never warns about the sidebar's activity poll", () => {
  trackRpcRequestSent("poll", WS_METHODS.serverGetMachineActivity);
  vi.advanceTimersByTime(600_000);

  expect(warnings).toEqual([]);
});
