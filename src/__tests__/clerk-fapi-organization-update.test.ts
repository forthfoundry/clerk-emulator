import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - clerk-js updates an organization", () => {
  let emulator: ClerkTestEmulator;
  let acmeId: string;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    acmeId = getClerkStore(emulator.store).organizations.findOneBy("slug", "acme")!.clerk_id;
    // Another organization, whose slug Acme can't take.
    await fetch(`${emulator.url}/v1/organizations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Other", slug: "other" }),
    });
  });

  afterAll(async () => {
    await emulator?.close();
  });

  // Signs a user in on a browser of its own; returns the browser's dev browser token and session.
  async function signIn(identifier: string, password?: string) {
    const browser = ((await (await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string })
      .id;
    if (!password) {
      // Bob has no password: sign him in with the emulator's fixed email code.
      const created = await form(browser, "/v1/client/sign_ins", { identifier });
      const { response } = (await created.json()) as { response: { id: string } };
      const done = await form(browser, `/v1/client/sign_ins/${response.id}/attempt_first_factor`, {
        strategy: "email_code",
        code: "424242",
      });
      return { browser, sessionId: ((await done.json()) as any).response.created_session_id as string };
    }
    const res = await form(browser, "/v1/client/sign_ins", { identifier, password });
    return { browser, sessionId: ((await res.json()) as any).response.created_session_id as string };
  }

  function form(browser: string, path: string, body: Record<string, string>, query: Record<string, string> = {}) {
    const url = new URL(path, emulator.url);
    url.searchParams.set("__clerk_db_jwt", browser);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
  }

  function update(who: { browser: string; sessionId: string }, body: Record<string, string>) {
    return form(who.browser, `/v1/organizations/${acmeId}`, body, { _method: "PATCH", _clerk_session_id: who.sessionId });
  }

  it("lets an admin rename the organization and change its slug", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const res = await update(alice, { name: "Acme Renamed", slug: "acme-renamed" });
    expect(res.status).toBe(200);
    const { response } = (await res.json()) as { response: Record<string, unknown> };
    expect(response).toMatchObject({ object: "organization", id: acmeId, name: "Acme Renamed", slug: "acme-renamed" });

    const stored = getClerkStore(emulator.store).organizations.findOneBy("clerk_id", acmeId)!;
    expect(stored.name).toBe("Acme Renamed");
    expect(stored.slug).toBe("acme-renamed");
  });

  it("accepts a plain PATCH too", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const url = `${emulator.url}/v1/organizations/${acmeId}?__clerk_db_jwt=${alice.browser}&_clerk_session_id=${alice.sessionId}`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "Acme Patched" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).response.name).toBe("Acme Patched");
  });

  it("refuses a slug another organization holds", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const res = await update(alice, { slug: "other" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).errors[0].code).toBe("form_identifier_exists");
  });

  it("refuses a member without org:sys_profile:manage", async () => {
    const bob = await signIn("bob@example.com");
    expect((await update(bob, { name: "Bob's now" })).status).toBe(403);
  });

  it("refuses a session from another browser", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const other = await signIn("alice@example.com", "alice123");
    const res = await update({ browser: other.browser, sessionId: alice.sessionId }, { name: "Hijacked" });
    expect(res.status).toBe(401);
  });

  it("refuses an organization the user doesn't belong to", async () => {
    await fetch(`${emulator.url}/v1/users`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email_address: ["outsider@example.com"], password: "outsider123" }),
    });
    const outsider = await signIn("outsider@example.com", "outsider123");
    expect((await update(outsider, { name: "Not mine" })).status).toBe(404);
  });

  it("still serves the Backend API's update with a secret key", async () => {
    const res = await fetch(`${emulator.url}/v1/organizations/${acmeId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Acme Backend" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { name: string }).name).toBe("Acme Backend");
  });
});
