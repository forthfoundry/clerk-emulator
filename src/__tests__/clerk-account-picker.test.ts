import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getClerkStore } from "../index.js";
import { ACCOUNT_PICKER_TICKET_PATH } from "../routes/account-portal.js";
import { startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

// The sign-in page's account picker (account-portal.ts), and the first factors a user without a
// password is offered.

describe("Clerk plugin - account picker and first factors", () => {
  let emulator: ClerkTestEmulator;

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
  });

  afterAll(async () => {
    await emulator?.close();
  });

  const userId = (email: string) => {
    const cs = getClerkStore(emulator.store);
    return cs.emailAddresses.findOneBy("email_address", email)!.user_id;
  };

  const fapi = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${emulator.url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { response?: Record<string, any>; errors?: { code: string }[] } };
  };

  const ticket = (user_id: string, origin: string | null = emulator.url) =>
    fetch(`${emulator.url}${ACCOUNT_PICKER_TICKET_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify({ user_id }),
    });

  describe("first factors", () => {
    const factors = async (identifier: string) => {
      const { body } = await fapi("/v1/client/sign_ins", { identifier });
      return body.response!;
    };

    it("offers a user without a password the email code alone", async () => {
      const signIn = await factors("bob@example.com");
      expect(signIn.supported_first_factors.map((f: { strategy: string }) => f.strategy)).toEqual(["email_code"]);
    });

    it("offers a user with a password both", async () => {
      const signIn = await factors("alice@example.com");
      expect(signIn.supported_first_factors.map((f: { strategy: string }) => f.strategy)).toEqual(["password", "email_code"]);
    });

    it("refuses a password for a user who has none", async () => {
      const signIn = await factors("bob@example.com");
      for (const password of ["", "anything"]) {
        const { status } = await fapi(`/v1/client/sign_ins/${signIn.id}/attempt_first_factor`, { strategy: "password", password });
        expect(status).toBe(422);
      }
      const { body } = await fapi(`/v1/client/sign_ins/${signIn.id}/attempt_first_factor`, { strategy: "email_code", code: "424242" });
      expect(body.response!.status).toBe("complete");
    });

    it("refuses a first factor it does not check, rather than verifying it", async () => {
      const signIn = await factors("alice@example.com");
      const { status, body } = await fapi(`/v1/client/sign_ins/${signIn.id}/attempt_first_factor`, { strategy: "phone_code", code: "1" });
      expect(status).toBe(422);
      expect(body.errors?.[0]?.code).toBe("strategy_for_user_invalid");
    });
  });

  describe("the picker", () => {
    const page = async (path: string) => {
      const res = await fetch(`${emulator.url}${path}`);
      expect(res.status).toBe(200);
      return res.text();
    };

    it("lists each account on the sign-in page, marked as the emulator's", async () => {
      const html = await page("/sign-in");
      expect(html).toContain("local development only");
      expect(html).toContain(`<option value="${userId("alice@example.com")}">alice@example.com · Acme Corp, admin</option>`);
      expect(html).toContain("mfa@example.com · no organization");
      // A later step of the component's is the same page.
      expect(await page("/sign-in/factor-one")).toContain('id="picker"');
    });

    it("is not on the sign-up page", async () => {
      expect(await page("/sign-up")).not.toContain('id="picker"');
    });

    it("escapes what users wrote, such as an organization's name", async () => {
      const cs = getClerkStore(emulator.store);
      const org = cs.organizations.all()[0]!;
      cs.organizations.update(org.id, { name: "<script>alert(1)</script>" });
      try {
        const html = await page("/sign-in");
        expect(html).not.toContain("<script>alert(1)</script>");
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      } finally {
        cs.organizations.update(org.id, { name: org.name });
      }
    });

    it("leaves out a banned user, and will not sign in as one", async () => {
      const cs = getClerkStore(emulator.store);
      const user = cs.users.findOneBy("clerk_id", userId("bob@example.com"))!;
      cs.users.update(user.id, { banned: true });
      try {
        expect(await page("/sign-in")).not.toContain("bob@example.com");
        expect((await ticket(user.clerk_id)).status).toBe(404);
      } finally {
        cs.users.update(user.id, { banned: false });
      }
    });

    it("signs in as the chosen account with a ticket, a second factor included", async () => {
      const res = await ticket(userId("mfa@example.com"));
      expect(res.status).toBe(200);
      const { ticket: token } = (await res.json()) as { ticket: string };
      const { body } = await fapi("/v1/client/sign_ins", { strategy: "ticket", ticket: token });
      expect(body.response!.status).toBe("complete");
      expect(body.response!.created_session_id).toMatch(/^sess_/);

      // A ticket is spent once redeemed.
      expect((await fapi("/v1/client/sign_ins", { strategy: "ticket", ticket: token })).status).toBe(422);
    });

    it("answers only the emulator's own page", async () => {
      expect((await ticket(userId("alice@example.com"), null)).status).toBe(403);
      expect((await ticket(userId("alice@example.com"), "http://localhost:3000")).status).toBe(403);
    });

    it("refuses an unknown account", async () => {
      expect((await ticket("user_unknown")).status).toBe(404);
    });
  });
});
