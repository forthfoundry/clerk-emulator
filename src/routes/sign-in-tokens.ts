import type { RouteContext, Store } from "../framework/index.js";
import { generateClerkId, nowUnix } from "../helpers.js";
import { clerkError, isAuthResponse, readJsonBody, requireSecretKey } from "../route-helpers.js";
import { getClerkStore } from "../store.js";

// Sign-in tokens: the Backend API mints a one-time ticket for a user
// (`POST /v1/sign_in_tokens`, @clerk/backend's `signInTokens.createSignInToken`),
// and FAPI's sign-in create redeems it with `strategy=ticket`. It is how a test
// or a server hands a provisioned user to a browser without a password.

interface SignInToken {
  id: string;
  userId: string;
  status: "pending" | "accepted" | "revoked";
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

const THIRTY_DAYS = 30 * 24 * 3600;

function signInTokens(store: Store): Map<string, SignInToken> {
  let map = store.getData<Map<string, SignInToken>>("clerk.sign_in_tokens");
  if (!map) {
    map = new Map();
    store.setData("clerk.sign_in_tokens", map);
  }
  return map;
}

/** The ticket's user id, or null when it is unknown, used, revoked or expired. Redeeming spends it. */
export function redeemSignInToken(store: Store, ticket: string): string | null {
  const entry = signInTokens(store).get(ticket);
  if (!entry || entry.status !== "pending" || entry.expiresAt < nowUnix()) return null;
  entry.status = "accepted";
  entry.updatedAt = nowUnix();
  return entry.userId;
}

/** Mints a one-time ticket for `userId`, redeemed by FAPI's sign-in create with `strategy=ticket`. */
export function mintSignInToken(store: Store, userId: string, expiresInSeconds = THIRTY_DAYS): { token: string; entry: SignInToken } {
  const now = nowUnix();
  const token = generateClerkId("") + generateClerkId("");
  const entry: SignInToken = {
    id: generateClerkId("sit_"),
    userId,
    status: "pending",
    expiresAt: now + expiresInSeconds,
    createdAt: now,
    updatedAt: now,
  };
  signInTokens(store).set(token, entry);
  return { token, entry };
}

export function signInTokenRoutes({ app, store, baseUrl, tokenMap }: RouteContext): void {
  const cs = getClerkStore(store);

  const signInTokenJson = (token: string, entry: SignInToken) => ({
    object: "sign_in_token",
    id: entry.id,
    user_id: entry.userId,
    token,
    status: entry.status,
    url: `${baseUrl}/v1/tickets/accept?ticket=${token}`,
    created_at: entry.createdAt,
    updated_at: entry.updatedAt,
  });

  app.post("/v1/sign_in_tokens", async (c) => {
    const auth = requireSecretKey(c, tokenMap);
    if (isAuthResponse(auth)) return auth;

    const body = await readJsonBody(c);
    const userId = typeof body.user_id === "string" ? body.user_id : "";
    if (!cs.users.findOneBy("clerk_id", userId)) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "User not found");

    const expiresIn = Number(body.expires_in_seconds) > 0 ? Number(body.expires_in_seconds) : THIRTY_DAYS;
    const { token, entry } = mintSignInToken(store, userId, expiresIn);
    return c.json(signInTokenJson(token, entry));
  });
}
