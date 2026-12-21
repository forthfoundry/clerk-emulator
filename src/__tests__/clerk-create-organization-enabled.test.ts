import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClerkClient } from "@clerk/backend";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - users may create organizations", () => {
  let emulator: ClerkTestEmulator;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
  });

  afterAll(async () => {
    await emulator?.close();
  });

  it("says so on the Backend API's user", async () => {
    const clerk = createClerkClient({ secretKey: clerkTestSecretKey, apiUrl: emulator.url });
    const alice = getClerkStore(emulator.store).users.findOneBy("first_name", "Alice")!;
    const user = await clerk.users.getUser(alice.clerk_id);
    expect(user.createOrganizationEnabled).toBe(true);
    expect(user.createOrganizationsLimit).toBeNull();
  });

  it("says so on the user clerk-js reads from the client", async () => {
    const res = await fetch(`${emulator.url}/v1/client/sign_ins`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ identifier: "alice@example.com", password: "alice123" }),
    });
    const { client } = (await res.json()) as { client: { sessions: Array<{ user: Record<string, unknown> }> } };
    expect(client.sessions[0]!.user.create_organization_enabled).toBe(true);
    expect(client.sessions[0]!.user.create_organizations_limit).toBeNull();
  });
});
