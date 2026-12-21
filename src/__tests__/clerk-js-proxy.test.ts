import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

const require = createRequire(import.meta.url);
// `@clerk/clerk-js` exports none of its `dist/` files by path; its main entry lives there.
const clerkJsDist = dirname(require.resolve("@clerk/clerk-js"));

describe("Clerk plugin - clerk-js bundle", () => {
  let emulator: ClerkTestEmulator;
  const cdnRequests: string[] = [];

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
  });

  // Every request to jsDelivr is recorded and answered here, so nothing reaches the network.
  function stubCdn() {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://cdn.jsdelivr.net/")) {
        cdnRequests.push(url);
        return new Response("// from the CDN", { headers: { "Content-Type": "application/javascript" } });
      }
      return realFetch(input, init);
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    cdnRequests.length = 0;
  });

  afterAll(async () => {
    await emulator?.close();
  });

  it("serves the installed clerk-js for its major, minor or exact version, with no network", async () => {
    stubCdn();
    const expected = readFileSync(join(clerkJsDist, "clerk.browser.js"));
    for (const version of ["6", "6.39", "6.39.0"]) {
      const res = await fetch(`${emulator.url}/npm/@clerk/clerk-js@${version}/dist/clerk.browser.js`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(Buffer.from(await res.arrayBuffer()).equals(expected)).toBe(true);
    }
    expect(cdnRequests).toEqual([]);
  });

  it("serves the chunks clerk-js loads beside it, and the installed @clerk/ui", async () => {
    stubCdn();
    const chunk = (await import("node:fs")).readdirSync(clerkJsDist).find((f) => /^\d+_clerk\.browser_.*\.js$/.test(f))!;
    expect((await fetch(`${emulator.url}/npm/@clerk/clerk-js@6/dist/${chunk}`)).status).toBe(200);
    expect((await fetch(`${emulator.url}/npm/@clerk/ui@1/dist/ui.browser.js`)).status).toBe(200);
    expect(cdnRequests).toEqual([]);
  });

  it("refuses a file the installed package doesn't hold, or one outside it, without the CDN", async () => {
    stubCdn();
    expect((await fetch(`${emulator.url}/npm/@clerk/clerk-js@6/dist/missing.js`)).status).toBe(404);
    expect((await fetch(`${emulator.url}/npm/@clerk/clerk-js@6/..%2F..%2F..%2Fpackage.json`)).status).toBe(404);
    expect(cdnRequests).toEqual([]);
  });

  it("proxies any other version from jsDelivr", async () => {
    stubCdn();
    const res = await fetch(`${emulator.url}/npm/@clerk/clerk-js@5.125.13/dist/clerk.browser.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("// from the CDN");
    expect(cdnRequests).toEqual(["https://cdn.jsdelivr.net/npm/@clerk/clerk-js@5.125.13/dist/clerk.browser.js"]);
  });
});
