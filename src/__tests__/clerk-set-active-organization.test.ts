import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { getClerkStore } from "../index.js";
import { clerkTestSecretKey, startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

type Claims = Record<string, any>;

describe("Clerk plugin - setActive changes the active organization", () => {
  let emulator: ClerkTestEmulator;
  let acmeId: string;
  let betaId: string;
  let browser: string;
  let sessionId: string;
  const realNow = Date.now;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    const cs = getClerkStore(emulator.store);
    const alice = cs.users.findOneBy("first_name", "Alice")!;
    acmeId = cs.organizations.findOneBy("slug", "acme")!.clerk_id;

    // A second organization of Alice's. Acme stays her first membership, so it
    // is the one her tokens carry until she chooses another.
    const orgRes = await fetch(`${emulator.url}/v1/organizations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Beta", slug: "beta", created_by: alice.clerk_id }),
    });
    betaId = ((await orgRes.json()) as { id: string }).id;

    browser = ((await (await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string }).id;
    const signIn = await fapi("/v1/client/sign_ins", { identifier: "alice@example.com", password: "alice123" });
    sessionId = ((await signIn.json()) as { response: { created_session_id: string } }).response.created_session_id;
  });

  afterEach(() => {
    Date.now = realNow;
  });

  afterAll(async () => {
    await emulator?.close();
  });

  function fapi(path: string, body?: Record<string, string>) {
    return fetch(`${emulator.url}${path}?__clerk_db_jwt=${browser}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
      body: body ? new URLSearchParams(body) : undefined,
    });
  }

  async function touch(activeOrganizationId: string) {
    const res = await fapi(`/v1/client/sessions/${sessionId}/touch`, { active_organization_id: activeOrganizationId });
    expect(res.ok).toBe(true);
    return (await res.json()) as {
      response: { last_active_organization_id: string | null; last_active_token: { jwt: string } };
      client: { updated_at: number };
    };
  }

  async function token(body: Record<string, string> = {}): Promise<Claims> {
    const res = await fapi(`/v1/client/sessions/${sessionId}/tokens`, body);
    return decodeJwt(((await res.json()) as { jwt: string }).jwt) as Claims;
  }

  // Moves the clock on, so a change to the client's (second-granularity) updated_at shows.
  function later(seconds: number) {
    const base = Date.now();
    Date.now = () => base + seconds * 1000;
  }

  it("carries the first membership until an organization is chosen", async () => {
    expect((await token()).org_id).toBe(acmeId);
  });

  it("switches the session's organization and moves the client on", async () => {
    const before = (await (await fapi("/v1/client")).json()) as { response: { updated_at: number } };

    later(10);
    const { response, client } = await touch(betaId);
    expect(response.last_active_organization_id).toBe(betaId);
    expect((decodeJwt(response.last_active_token.jwt) as Claims).org_id).toBe(betaId);
    expect(client.updated_at).toBeGreaterThan(before.response.updated_at);

    const claims = await token();
    expect(claims.org_id).toBe(betaId);
    expect(claims.org_slug).toBe("beta");
    expect(claims.org_role).toBe("org:admin");
  });

  it("leaves the client alone when the organization doesn't change", async () => {
    const before = await touch(betaId);
    later(10);
    const after = await touch(betaId);
    expect(after.client.updated_at).toBe(before.client.updated_at);
  });

  it("mints a token for another organization without switching to it", async () => {
    expect((await token({ organization_id: acmeId })).org_id).toBe(acmeId);
    expect((await token({ organization_id: "" })).org_id).toBeUndefined();
    expect((await token()).org_id).toBe(betaId);
  });

  it("carries the active organization in v2 tokens", async () => {
    const res = await fetch(
      `${emulator.url}/v1/client/sessions/${sessionId}/tokens?__clerk_db_jwt=${browser}&__clerk_api_version=2025-04-10`,
      { method: "POST" },
    );
    const claims = decodeJwt(((await res.json()) as { jwt: string }).jwt) as Claims;
    expect(claims.o.id).toBe(betaId);
    expect(claims.o.slg).toBe("beta");
  });

  it("carries it in Backend API session tokens", async () => {
    const res = await fetch(`${emulator.url}/v1/sessions/${sessionId}/tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clerkTestSecretKey}` },
    });
    expect((decodeJwt(((await res.json()) as { jwt: string }).jwt) as Claims).org_id).toBe(betaId);
  });

  it("carries it in the handshake's session cookie", async () => {
    const redirectUrl = "https://app.example.test/";
    const res = await fetch(
      `${emulator.url}/v1/client/handshake?__clerk_db_jwt=${browser}&redirect_url=${encodeURIComponent(redirectUrl)}`,
      { redirect: "manual" },
    );
    const handshakeToken = new URL(res.headers.get("location")!).searchParams.get("__clerk_handshake")!;
    const { handshake } = decodeJwt(handshakeToken) as { handshake: string[] };
    const session = handshake.find((c) => c.startsWith("__session=ey"))!;
    const jwt = session.slice("__session=".length).split(";")[0]!;
    expect((decodeJwt(jwt) as Claims).org_id).toBe(betaId);
  });

  it("switches to the personal account", async () => {
    const { response } = await touch("");
    expect(response.last_active_organization_id).toBeNull();
    const claims = await token();
    expect(claims.org_id).toBeUndefined();
    expect(claims.sid).toBe(sessionId);
  });
});
