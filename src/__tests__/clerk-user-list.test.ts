import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClerkClient } from "@clerk/backend";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("Clerk plugin - GET /v1/users filters", () => {
  let emulator: ClerkTestEmulator;
  let clerk: ReturnType<typeof createClerkClient>;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    clerk = createClerkClient({ secretKey: clerkTestSecretKey, apiUrl: emulator.url });
  });

  afterAll(async () => {
    await emulator?.close();
  });

  it("keeps only the users named by user_id", async () => {
    const cs = getClerkStore(emulator.store);
    const alice = cs.users.findOneBy("first_name", "Alice")!;
    // A user created after Alice is newer, so the unfiltered list would put it first.
    await clerk.users.createUser({ emailAddress: ["newest@example.com"], password: "supersecret123" });

    const { data } = await clerk.users.getUserList({ userId: [alice.clerk_id], limit: 1 });
    expect(data.map((u) => u.id)).toEqual([alice.clerk_id]);
  });

  it("answers nothing for an unknown user_id", async () => {
    const { data } = await clerk.users.getUserList({ userId: ["user_missing"] });
    expect(data).toEqual([]);
  });

  it("keeps only members of the organizations named by organization_id", async () => {
    const cs = getClerkStore(emulator.store);
    const acme = cs.organizations.findOneBy("slug", "acme")!;
    const members = new Set(cs.memberships.findBy("org_id", acme.clerk_id).map((m) => m.user_id));

    const { data } = await clerk.users.getUserList({ organizationId: [acme.clerk_id] });
    expect(new Set(data.map((u) => u.id))).toEqual(members);
  });

  it("combines user_id and organization_id", async () => {
    const cs = getClerkStore(emulator.store);
    const acme = cs.organizations.findOneBy("slug", "acme")!;
    const mfa = cs.users.findOneBy("first_name", "Mfa")!;
    const bob = cs.users.findOneBy("first_name", "Bob")!;

    const { data } = await clerk.users.getUserList({
      userId: [mfa.clerk_id, bob.clerk_id],
      organizationId: [acme.clerk_id],
    });
    expect(data.map((u) => u.id)).toEqual([bob.clerk_id]);
  });
});
