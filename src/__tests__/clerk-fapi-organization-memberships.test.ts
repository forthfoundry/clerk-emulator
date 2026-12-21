import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - clerk-js lists an organization's members", () => {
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

  function list(who: { browser: string; sessionId: string }, query = "", orgId = acmeId) {
    return fetch(
      `${emulator.url}/v1/organizations/${orgId}/memberships?__clerk_db_jwt=${who.browser}&_clerk_session_id=${who.sessionId}${query}`,
    );
  }

  it("answers a member with every membership and its public user data", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const res = await list(alice, "&paginated=true");
    expect(res.status).toBe(200);
    const { response } = (await res.json()) as { response: { data: any[]; total_count: number } };
    expect(response.total_count).toBe(2);
    const bob = response.data.find((m) => m.public_user_data.identifier === "bob@example.com");
    expect(bob).toMatchObject({
      object: "organization_membership",
      role: "org:member",
      organization: { id: acmeId, slug: "acme" },
      public_user_data: { user_id: expect.stringMatching(/^user_/), has_image: false },
    });
  });

  it("filters by role, as `role[]` or `role`", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    for (const query of ["&role[]=org:admin", "&role=org:admin"]) {
      const { response } = (await (await list(alice, query)).json()) as { response: { data: any[]; total_count: number } };
      expect(response.total_count).toBe(1);
      expect(response.data.map((m) => m.public_user_data.identifier)).toEqual(["alice@example.com"]);
    }
  });

  it("pages with limit and offset, counting every match", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const first = ((await (await list(alice, "&limit=1")).json()) as any).response;
    const second = ((await (await list(alice, "&limit=1&offset=1")).json()) as any).response;
    expect(first.total_count).toBe(2);
    expect(first.data).toHaveLength(1);
    expect(second.data).toHaveLength(1);
    expect(second.data[0].id).not.toBe(first.data[0].id);
  });

  it("refuses a session from another browser", async () => {
    const alice = await signIn("alice@example.com", "alice123");
    const other = await signIn("alice@example.com", "alice123");
    expect((await list({ browser: other.browser, sessionId: alice.sessionId })).status).toBe(401);
  });

  it("refuses an organization the user doesn't belong to, or that doesn't exist", async () => {
    await fetch(`${emulator.url}/v1/users`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email_address: ["outsider@example.com"], password: "outsider123" }),
    });
    const outsider = await signIn("outsider@example.com", "outsider123");
    expect((await list(outsider)).status).toBe(404);
    expect((await list(outsider, "", "org_missing")).status).toBe(404);
  });

  it("still serves the Backend API's list with a secret key", async () => {
    const res = await fetch(`${emulator.url}/v1/organizations/${acmeId}/memberships`, {
      headers: { Authorization: `Bearer ${clerkTestSecretKey}` },
    });
    expect(res.status).toBe(200);
  });
});
