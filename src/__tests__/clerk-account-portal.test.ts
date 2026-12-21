import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PUBLISHABLE_KEY, setEmulatorConfig } from "../index.js";
import { startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

const require = createRequire(import.meta.url);
const clerkJsVersion = (
  JSON.parse(readFileSync(join(dirname(require.resolve("@clerk/clerk-js")), "..", "package.json"), "utf8")) as {
    version: string;
  }
).version;

describe("Clerk plugin - account portal", () => {
  let emulator: ClerkTestEmulator;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
  });

  afterAll(async () => {
    await emulator?.close();
  });

  const environment = async (prefix = "") => {
    const res = await fetch(`${emulator.url}${prefix}/v1/environment`);
    expect(res.status).toBe(200);
    // A FAPI response wraps its resource with the requesting client.
    return ((await res.json()) as { response: { display_config: Record<string, string> } }).response.display_config;
  };

  it("names its own pages as the sign-in and sign-up URLs, as Clerk names its Account Portal", async () => {
    const display = await environment();
    expect(display.sign_in_url).toBe(`${emulator.url}/sign-in`);
    expect(display.sign_up_url).toBe(`${emulator.url}/sign-up`);
  });

  it("names the configured pages instead when set", async () => {
    setEmulatorConfig(emulator.store, { signInUrl: "/sign-in", signUpUrl: "/register" });
    try {
      const display = await environment();
      expect(display.sign_in_url).toBe("/sign-in");
      expect(display.sign_up_url).toBe("/register");
    } finally {
      setEmulatorConfig(emulator.store, { signInUrl: undefined, signUpUrl: undefined });
    }
  });

  it("serves a sign-in page mounting clerk-js's SignIn from the bundles it carries", async () => {
    const res = await fetch(`${emulator.url}/sign-in?redirect_url=http%3A%2F%2Flocalhost%3A3000%2F`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`src="/npm/@clerk/clerk-js@${clerkJsVersion}/dist/clerk.browser.js"`);
    expect(html).toContain(`data-clerk-publishable-key="${DEFAULT_PUBLISHABLE_KEY}"`);
    expect(html).toContain('data-clerk-proxy-url="/__clerk"');
    expect(html).toContain("mountSignIn");
    expect(html).toContain('"path":"/sign-in"');
  });

  it("serves the sign-up page under its own path and the steps beneath it", async () => {
    for (const path of ["/sign-up", "/sign-up/verify-email-address"]) {
      const html = await (await fetch(`${emulator.url}${path}`)).text();
      expect(html).toContain("mountSignUp");
      expect(html).toContain('"path":"/sign-up"');
    }
  });

  it("puts the configured publishable key in the page, escaped", async () => {
    setEmulatorConfig(emulator.store, { publishableKey: 'pk_test_"><script>' });
    try {
      const html = await (await fetch(`${emulator.url}/sign-in`)).text();
      expect(html).toContain('data-clerk-publishable-key="pk_test_&quot;&gt;&lt;script&gt;"');
    } finally {
      setEmulatorConfig(emulator.store, { publishableKey: DEFAULT_PUBLISHABLE_KEY });
    }
  });

  it("answers the Frontend API under /__clerk for the portal's clerk-js", async () => {
    const display = await environment("/__clerk");
    expect(display.sign_in_url).toBe(`${emulator.url}/sign-in`);
    expect(display).toEqual(await environment());
    const devBrowser = await fetch(`${emulator.url}/__clerk/v1/dev_browser`, { method: "POST" });
    expect(devBrowser.status).toBe(200);
    expect(((await devBrowser.json()) as { id: string }).id).toBeTruthy();
  });
});
