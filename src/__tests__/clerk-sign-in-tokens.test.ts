import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClerkClient } from "@clerk/backend";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - sign-in tokens and the ticket strategy", () => {
  let emulator: ClerkTestEmulator;
  let clerk: ReturnType<typeof createClerkClient>;
  let bobId: string;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    clerk = createClerkClient({ secretKey: clerkTestSecretKey, apiUrl: emulator.url });
    bobId = getClerkStore(emulator.store).users.findOneBy("first_name", "Bob")!.clerk_id;
  });

  afterAll(async () => {
    await emulator?.close();
  });

  // A browser of its own, identified by a dev browser token.
  async function devBrowser(): Promise<string> {
    const res = await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" });
    return ((await res.json()) as { id: string }).id;
  }

  function redeem(ticket: string, browser: string) {
    return fetch(`${emulator.url}/v1/client/sign_ins?__clerk_db_jwt=${browser}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ strategy: "ticket", ticket }),
    });
  }

  it("mints a ticket with @clerk/backend's createSignInToken", async () => {
    const token = await clerk.signInTokens.createSignInToken({ userId: bobId, expiresInSeconds: 600 });
    expect(token.id).toMatch(/^sit_/);
    expect(token.userId).toBe(bobId);
    expect(token.status).toBe("pending");
    expect(token.token).toBeTruthy();
  });

  it("signs the ticket's user in on the browser that redeems it", async () => {
    const { token } = await clerk.signInTokens.createSignInToken({ userId: bobId, expiresInSeconds: 600 });
    const browser = await devBrowser();

    const res = await redeem(token, browser);
    expect(res.ok).toBe(true);
    const { response, client } = (await res.json()) as {
      response: { status: string; created_session_id: string };
      client: { sessions: Array<{ id: string; user: { id: string } }>; last_active_session_id: string };
    };
    expect(response.status).toBe("complete");
    expect(client.sessions.map((s) => s.user.id)).toEqual([bobId]);
    expect(client.last_active_session_id).toBe(response.created_session_id);

    // Another browser stays signed out.
    const other = await fetch(`${emulator.url}/v1/client?__clerk_db_jwt=${await devBrowser()}`);
    const { response: otherClient } = (await other.json()) as { response: { sessions: unknown[] } };
    expect(otherClient.sessions).toEqual([]);
  });

  it("redeems a ticket once", async () => {
    const { token } = await clerk.signInTokens.createSignInToken({ userId: bobId, expiresInSeconds: 600 });
    expect((await redeem(token, await devBrowser())).ok).toBe(true);

    const again = await redeem(token, await devBrowser());
    expect(again.status).toBe(422);
    const body = (await again.json()) as { errors: Array<{ code: string }> };
    expect(body.errors[0]!.code).toBe("ticket_invalid");
  });

  it("refuses an unknown ticket", async () => {
    expect((await redeem("not-a-ticket", await devBrowser())).status).toBe(422);
  });

  it("refuses an expired ticket", async () => {
    const { token } = await clerk.signInTokens.createSignInToken({ userId: bobId, expiresInSeconds: 1 });
    const realNow = Date.now;
    Date.now = () => realNow() + 5000;
    try {
      expect((await redeem(token, await devBrowser())).status).toBe(422);
    } finally {
      Date.now = realNow;
    }
  });

  it("needs the secret key and a known user to mint one", async () => {
    const anonymous = await fetch(`${emulator.url}/v1/sign_in_tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: bobId }),
    });
    expect(anonymous.status).toBe(401);

    await expect(clerk.signInTokens.createSignInToken({ userId: "user_missing", expiresInSeconds: 60 })).rejects.toThrow();
  });
});
