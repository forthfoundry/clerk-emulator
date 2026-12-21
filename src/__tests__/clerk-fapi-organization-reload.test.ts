import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - clerk-js re-reads an organization", () => {
  let emulator: ClerkTestEmulator;
  let acmeId: string;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    acmeId = getClerkStore(emulator.store).organizations.findOneBy("slug", "acme")!.clerk_id;
  });

  afterAll(async () => {
    await emulator?.close();
  });

  // Signs a user in on a browser of its own; returns the browser's dev browser token and session.
  async function signIn(identifier: string, password: string) {
    const browser = ((await (await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string })
      .id;
    const res = await fetch(`${emulator.url}/v1/client/sign_ins?__clerk_db_jwt=${browser}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ identifier, password }),
    });
    return { browser, sessionId: ((await res.json()) as any).response.created_session_id as string };
  }

  function reload(who: { browser: string; sessionId: string }, orgId = acmeId) {
    return fetch(`${emulator.url}/v1/organizations/${orgId}?__clerk_db_jwt=${who.browser}&_clerk_session_id=${who.sessionId}`);
  }

  it("answers a member with the FAPI organization", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const res = await reload(alice);
    expect(res.status).toBe(200);
    const { response, client } = (await res.json()) as { response: Record<string, unknown>; client: unknown };
    expect(response).toMatchObject({ object: "organization", id: acmeId, name: "Acme Corp", slug: "acme" });
    expect(client).toBeDefined();
  });

  it("refuses a session from another browser", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const other = await signIn("alice@example.com", "alice123");
    expect((await reload({ browser: other.browser, sessionId: alice.sessionId })).status).toBe(401);
  });

  it("refuses an organization the user doesn't belong to, or that doesn't exist", async () => {
    await fetch(`${emulator.url}/v1/users`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email_address: ["outsider@example.com"], password: "outsider123" }),
    });
    const outsider = await signIn("outsider@example.com", "outsider123");
    expect((await reload(outsider)).status).toBe(404);
    expect((await reload(outsider, "org_missing")).status).toBe(404);
  });

  it("still serves the Backend API's read with a secret key", async () => {
    const res = await fetch(`${emulator.url}/v1/organizations/${acmeId}`, {
      headers: { Authorization: `Bearer ${clerkTestSecretKey}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string; object: string }).object).toBe("organization");
  });
});
