import { expect, it, vi } from "vite-plus/test";

const observe = vi.hoisted(() => ({
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => {}),
  reportError: vi.fn(),
}));

vi.mock("expo-observe", () => ({ Observe: observe }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { appVariant: "production" } } },
}));

it("never dispatches crash reports", async () => {
  await import("./observe");

  expect(observe.dispatchEvents).not.toHaveBeenCalled();
  expect(observe.configure).toHaveBeenCalledWith({
    dispatchingEnabled: false,
    environment: "production",
  });
});
