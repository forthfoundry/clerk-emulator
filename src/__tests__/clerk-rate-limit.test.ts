import { describe, expect, it } from "vitest";
import { createServer } from "../framework/index.js";
import { clerkPlugin } from "../index.js";

describe("rate limiting", () => {
  const { app } = createServer(clerkPlugin, {
    tokens: { sk_test_emulate: { login: "admin", id: 1, scopes: [] } },
  });

  it("counts requests made with a key", async () => {
    const res = await app.request("/v1/users", { headers: { Authorization: "Bearer sk_test_emulate" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("5000");
    expect(Number(res.headers.get("X-RateLimit-Remaining"))).toBeLessThan(5000);
  });

  it("leaves anonymous requests out of the budget", async () => {
    // Past the 5000 an hour that anonymous requests once shared.
    for (let i = 0; i < 5001; i++) {
      const res = await app.request("/v1/environment");
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Remaining")).toBeNull();
    }
  });
});
