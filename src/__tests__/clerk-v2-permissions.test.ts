import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClerkClient } from "@clerk/backend";
import { decodeJwt } from "jose";
import { DEFAULT_PUBLISHABLE_KEY, getClerkStore } from "../index.js";
import { encodeV2OrgPermissions } from "../helpers.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

describe("encodeV2OrgPermissions", () => {
  it("lists features, distinct names and one bitmask per feature", () => {
    expect(
      encodeV2OrgPermissions([
        "org:sys_memberships:read",
        "org:github:configure",
        "org:agent:configure",
        "org:agent:read",
        "org:billing:read",
      ]),
    ).toEqual({
      fea: "o:github,o:agent,o:billing",
      per: "configure,read",
      // github: configure (bit 0); agent: configure and read (bits 0, 1); billing: read (bit 1).
      fpm: "1,3,2",
    });
  });

  it("encodes nothing for system permissions alone", () => {
    expect(encodeV2OrgPermissions(["org:sys_profile:manage", "org:sys_memberships:read"])).toEqual({
      fea: "",
      per: "",
      fpm: "",
    });
  });
});

describe("Clerk plugin - v2 session token permissions", () => {
  let emulator: ClerkTestEmulator;
  let clerk: ReturnType<typeof createClerkClient>;
  let sessionId: string;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    clerk = createClerkClient({
      secretKey: clerkTestSecretKey,
      publishableKey: DEFAULT_PUBLISHABLE_KEY,
      apiUrl: emulator.url,
    });

    const cs = getClerkStore(emulator.store);
    const alice = cs.users.findOneBy("first_name", "Alice")!;
    const membership = cs.memberships.findBy("user_id", alice.clerk_id)[0]!;
    cs.memberships.update(membership.id, {
      permissions: [...membership.permissions, "org:github:configure", "org:agent:configure", "org:agent:read"],
    });

    const res = await fetch(`${emulator.url}/v1/sessions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: alice.clerk_id }),
    });
    sessionId = ((await res.json()) as { id: string }).id;
  });

  afterAll(async () => {
    await emulator?.close();
  });

  async function mintV2(): Promise<string> {
    const res = await fetch(`${emulator.url}/v1/sessions/${sessionId}/tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "clerk-api-version": "2025-04-10" },
    });
    return ((await res.json()) as { jwt: string }).jwt;
  }

  it("puts the custom permissions in fea, o.per and o.fpm", async () => {
    const claims = decodeJwt(await mintV2()) as Record<string, any>;
    expect(claims.v).toBe(2);
    expect(claims.fea).toBe("o:github,o:agent");
    expect(claims.o.per).toBe("configure,read");
    expect(claims.o.fpm).toBe("1,3");
  });

  it("is read back by @clerk/backend as the membership's permissions", async () => {
    const jwtKey = await (await fetch(`${emulator.url}/_emulate/jwt-public-key`)).text();
    const request = new Request("https://app.example.com/api", {
      headers: { Authorization: `Bearer ${await mintV2()}` },
    });

    const result = await clerk.authenticateRequest(request, { jwtKey });
    expect(result.isSignedIn).toBe(true);
    const auth = result.toAuth();
    expect(new Set(auth.orgPermissions)).toEqual(
      new Set(["org:github:configure", "org:agent:configure", "org:agent:read"]),
    );
    expect(auth.has({ permission: "org:agent:read" })).toBe(true);
    expect(auth.has({ permission: "org:github:read" })).toBe(false);
  });
});
