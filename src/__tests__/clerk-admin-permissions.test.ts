import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { getClerkStore } from "../index.js";
import { defaultOrganizationPermissions } from "../helpers.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

const ENV = "CLERK_EMULATOR_ADMIN_PERMISSIONS";

describe("defaultOrganizationPermissions with custom admin permissions", () => {
  const previous = process.env[ENV];
  afterEach(() => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  });

  it("gives only system permissions when none are configured", () => {
    delete process.env[ENV];
    expect(defaultOrganizationPermissions("org:admin").every((p) => p.startsWith("org:sys_"))).toBe(true);
  });

  it("appends the configured custom permissions to the admin role", () => {
    process.env[ENV] = " org:billing:manage, org:reports:read ";
    const permissions = defaultOrganizationPermissions("org:admin");
    expect(permissions).toContain("org:sys_profile:manage");
    expect(permissions.slice(-2)).toEqual(["org:billing:manage", "org:reports:read"]);
  });

  it("ignores system and malformed entries", () => {
    process.env[ENV] = "org:sys_billing:manage,billing:manage,org:billing,org:a:b:c,,org:reports:read";
    const custom = defaultOrganizationPermissions("org:admin").filter((p) => !p.startsWith("org:sys_"));
    expect(custom).toEqual(["org:reports:read"]);
  });

  it("leaves members unchanged", () => {
    process.env[ENV] = "org:billing:manage";
    expect(defaultOrganizationPermissions("org:member")).toEqual(["org:sys_memberships:read"]);
  });
});

describe("Clerk plugin - custom admin permissions on memberships", () => {
  let emulator: ClerkTestEmulator;
  const previous = process.env[ENV];

  beforeAll(async () => {
    process.env[ENV] = "org:billing:manage";
    emulator = await startClerkTestEmulator();
  });

  afterAll(async () => {
    await emulator?.close();
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  });

  it("grants them to seeded admins but not members", () => {
    const cs = getClerkStore(emulator.store);
    const acme = cs.organizations.findOneBy("slug", "acme")!;
    const memberships = cs.memberships.findBy("org_id", acme.clerk_id);
    expect(memberships.find((m) => m.role === "org:admin")!.permissions).toContain("org:billing:manage");
    expect(memberships.find((m) => m.role === "org:member")!.permissions).not.toContain("org:billing:manage");
  });

  it("grants them to the creator of a new organization", async () => {
    const cs = getClerkStore(emulator.store);
    const bob = cs.users.findOneBy("first_name", "Bob")!;
    const res = await fetch(`${emulator.url}/v1/organizations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bob's Org", created_by: bob.clerk_id }),
    });
    const org = (await res.json()) as { id: string };
    const membership = cs.memberships.findBy("org_id", org.id).find((m) => m.user_id === bob.clerk_id)!;
    expect(membership.role).toBe("org:admin");
    expect(membership.permissions).toContain("org:billing:manage");
  });

  it("grants them when a member is promoted to admin", async () => {
    const cs = getClerkStore(emulator.store);
    const acme = cs.organizations.findOneBy("slug", "acme")!;
    const bob = cs.users.findOneBy("first_name", "Bob")!;
    const res = await fetch(`${emulator.url}/v1/organizations/${acme.clerk_id}/memberships/${bob.clerk_id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "org:admin" }),
    });
    expect(res.ok).toBe(true);
    const membership = cs.memberships.findBy("org_id", acme.clerk_id).find((m) => m.user_id === bob.clerk_id)!;
    expect(membership.permissions).toContain("org:billing:manage");
  });
});
