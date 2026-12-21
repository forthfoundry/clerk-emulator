import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - clerk-js creates an organization", () => {
  let emulator: ClerkTestEmulator;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  function create(who: { browser: string; sessionId: string }, fields: Record<string, string>) {
    return fetch(`${emulator.url}/v1/organizations?__clerk_db_jwt=${who.browser}&_clerk_session_id=${who.sessionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  }

  it("creates the organization with its creator as admin, and sends both webhooks", async () => {
    const dispatch = vi.spyOn(emulator.webhooks, "dispatch");
    const alice = await signIn("alice@example.com", "alice123");
    const res = await create(alice, { name: "Alice's Builders" });
    expect(res.status).toBe(200);
    const { response, client } = (await res.json()) as { response: any; client: unknown };
    expect(response).toMatchObject({ object: "organization", name: "Alice's Builders", slug: "alice-s-builders", members_count: 1 });
    expect(client).toBeDefined();

    const cs = getClerkStore(emulator.store);
    const [membership] = cs.memberships.findBy("org_id", response.id);
    expect(membership).toMatchObject({ role: "org:admin", user_id: cs.sessions.findOneBy("clerk_id", alice.sessionId)!.user_id });
    expect(membership.permissions).toContain("org:sys_profile:manage");
    expect(dispatch.mock.calls.map((call) => call[0])).toEqual(["organization.created", "org_membership.created"]);
  });

  it("takes the slug it is given", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const { response } = (await (await create(alice, { name: "Second", slug: "second-co" })).json()) as { response: any };
    expect(response.slug).toBe("second-co");
  });

  it("refuses a missing name and a taken slug, naming the field", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const missing = await create(alice, { name: " " });
    expect(missing.status).toBe(422);
    expect(((await missing.json()) as any).errors[0]).toMatchObject({ code: "form_param_missing", meta: { param_name: "name" } });

    const taken = await create(alice, { name: "Acme again", slug: "acme" });
    expect(taken.status).toBe(422);
    expect(((await taken.json()) as any).errors[0]).toMatchObject({
      code: "form_identifier_exists",
      meta: { param_name: "slug" },
    });
  });

  it("refuses a session from another browser", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const other = await signIn("alice@example.com", "alice123");
    expect((await create({ browser: other.browser, sessionId: alice.sessionId }, { name: "Stolen" })).status).toBe(401);
  });

  it("still serves the Backend API's create with a secret key", async () => {
    const res = await fetch(`${emulator.url}/v1/organizations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Backend Co" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { slug: string }).slug).toBe("backend-co");
  });
});
