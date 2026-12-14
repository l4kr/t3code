import { describe, expect, it } from "vite-plus/test";

import { publicMcpUrl } from "./mcpGate";

describe("publicMcpUrl", () => {
  it("offers cloud apps only an environment's https address", () => {
    expect(publicMcpUrl("https://studio.example.com/base")).toBe("https://studio.example.com/mcp");
    expect(publicMcpUrl("http://192.168.1.4:3773")).toBeNull();
    expect(publicMcpUrl("not a url")).toBeNull();
    expect(publicMcpUrl(null)).toBeNull();
  });
});
