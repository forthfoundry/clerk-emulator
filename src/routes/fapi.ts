import type { RouteContext, Store, Context, AppEnv } from "../framework/index.js";
import { generateClerkId, nowUnix } from "../helpers.js";
import { clerkError, userResponse, resolveSessionOrgClaims, clerkApiTokenVersion, organizationResponse } from "../route-helpers.js";
import { getClerkStore } from "../store.js";
import { createSessionToken } from "./oauth.js";
import { buildEnvironmentJson } from "./fapi-environment.js";
import { parsePagination } from "../route-helpers.js";
import { fapiResponse, buildSessionJson, fapiMembershipJson, fapiOrganizationJson } from "./fapi-serializers.js";
import { dispatchClerkEvent } from "../webhook-events.js";
import { redeemSignInToken } from "./sign-in-tokens.js";
import type { ClerkClient, ClerkSession, ClerkUser } from "../entities.js";
import {
  activeSessionsForClient,
  createClient,
  getEmulatorConfig,
  resolveClient,
  resolveFlowClient,
  touchClient,
  writeClientCredentials,
  type ResolvedClient,
} from "./fapi-client.js";
import { defaultOrganizationPermissions } from "../helpers.js";
import { membershipResponse } from "../route-helpers.js";

// clerk-js posts FAPI bodies as application/x-www-form-urlencoded (with a JSON fallback).
async function readFapiBody(c: Context<AppEnv>): Promise<Record<string, string>> {
  const contentType = c.req.header("Content-Type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const parsed = (await c.req.json()) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
      return out;
    } catch {
      return {};
    }
  }
  try {
    const raw = await c.req.text();
    return Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return {};
  }
}

// FAPI form-validation error envelope (HTTP 422), as clerk-js expects.
function fapiFormError(c: Context<AppEnv>, code: string, message: string) {
  return c.json({ errors: [{ code, message, long_message: message }], meta: {} }, 422);
}

const PASSWORD_INCORRECT = "Password is incorrect. Try again, or use another method.";
const CODE_INCORRECT = "Incorrect code. Try again.";

// Fixed verification codes for the emulator (mirrors Clerk's test-mode 424242 convention).
const EMULATE_EMAIL_CODE = "424242";
const EMULATE_TOTP_CODE = "424242";

type Verification = { status: "verified" | "unverified"; strategy: string } | null;

type PendingSignIn = {
  id: string;
  client: ClerkClient;
  user: ClerkUser;
  status: "needs_first_factor" | "needs_second_factor" | "complete";
  createdSessionId: string | null;
  firstFactorVerification: Verification;
  secondFactorVerification: Verification;
};

function getSignIns(store: Store): Map<string, PendingSignIn> {
  let map = store.getData<Map<string, PendingSignIn>>("clerk.fapi.signIns");
  if (!map) {
    map = new Map();
    store.setData("clerk.fapi.signIns", map);
  }
  return map;
}

// Create an active session on the signing-in client and mark the sign-in complete.
function completeSignIn(store: Store, signIn: PendingSignIn) {
  const cs = getClerkStore(store);
  const now = nowUnix();
  const session = cs.sessions.insert({
    clerk_id: generateClerkId("sess_"),
    user_id: signIn.user.clerk_id,
    client_id: signIn.client.client_id,
    status: "active",
    last_active_at: now,
    expire_at: now + 86400,
    abandon_at: now + 604800,
    created_at_unix: now,
    updated_at_unix: now,
  });
  signIn.status = "complete";
  signIn.createdSessionId = session.clerk_id;
  // A new session changes the client, which moves __client_uat on.
  touchClient(store, signIn.client, { last_active_session_id: session.clerk_id });
  return session;
}

// First factor verified with `strategy`: go to MFA if the user has TOTP enabled, else complete.
function advanceAfterFirstFactor(store: Store, signIn: PendingSignIn, strategy: string): void {
  signIn.firstFactorVerification = { status: "verified", strategy };
  if (signIn.user.totp_enabled) {
    signIn.status = "needs_second_factor";
  } else {
    completeSignIn(store, signIn);
  }
}

function signInJson(cs: ReturnType<typeof getClerkStore>, signIn: PendingSignIn): Record<string, unknown> {
  const emails = cs.emailAddresses.findBy("user_id", signIn.user.clerk_id);
  const primaryEmail = emails.find((e) => e.is_primary) ?? emails[0];
  const identifier = primaryEmail?.email_address ?? signIn.user.username ?? signIn.user.clerk_id;

  // Forthfoundry fork: a password is offered only to a user who has one, as Clerk does. Offered
  // to every user, clerk-js led one without a password (signed up by code, or seeded without one)
  // to a password step they could not pass, and to the email code only through "Use another method".
  const firstFactors: Record<string, unknown>[] = signIn.user.password_enabled
    ? [{ strategy: "password", safe_identifier: identifier }]
    : [];
  if (primaryEmail) {
    firstFactors.push({
      strategy: "email_code",
      safe_identifier: primaryEmail.email_address,
      email_address_id: primaryEmail.email_id,
    });
  }

  const secondFactors: Record<string, unknown>[] = signIn.user.totp_enabled ? [{ strategy: "totp" }] : [];

  return {
    object: "sign_in",
    id: signIn.id,
    status: signIn.status,
    identifier,
    user_data: {
      first_name: signIn.user.first_name,
      last_name: signIn.user.last_name,
      image_url: signIn.user.image_url ?? `https://img.clerk.com/preview?seed=${signIn.user.clerk_id}`,
      has_image: signIn.user.image_url !== null,
    },
    supported_first_factors: firstFactors,
    supported_second_factors: secondFactors,
    first_factor_verification: signIn.firstFactorVerification,
    second_factor_verification: signIn.secondFactorVerification,
    created_session_id: signIn.createdSessionId,
  };
}

type PendingSignUp = {
  id: string;
  client: ClerkClient;
  email_address: string;
  password: string | null;
  first_name: string | null;
  last_name: string | null;
  emailVerification: Verification;
  status: "missing_requirements" | "complete";
  createdSessionId: string | null;
};

function getSignUps(store: Store): Map<string, PendingSignUp> {
  let map = store.getData<Map<string, PendingSignUp>>("clerk.fapi.signUps");
  if (!map) {
    map = new Map();
    store.setData("clerk.fapi.signUps", map);
  }
  return map;
}

function signUpJson(signUp: PendingSignUp): Record<string, unknown> {
  const emailVerified = signUp.emailVerification?.status === "verified";
  return {
    object: "sign_up",
    id: signUp.id,
    status: signUp.status,
    required_fields: ["email_address", "password"],
    optional_fields: ["first_name", "last_name"],
    missing_fields: signUp.status === "complete" ? [] : signUp.password ? [] : ["password"],
    unverified_fields: emailVerified ? [] : ["email_address"],
    verifications: {
      email_address: {
        status: signUp.emailVerification?.status ?? "unverified",
        strategy: signUp.emailVerification?.strategy ?? "email_code",
      },
      phone_number: null,
      web3_wallet: null,
      external_account: null,
    },
    username: null,
    email_address: signUp.email_address,
    phone_number: null,
    web3_wallet: null,
    first_name: signUp.first_name,
    last_name: signUp.last_name,
    has_password: signUp.password !== null,
    created_session_id: signUp.createdSessionId,
    created_user_id: null,
  };
}

export function fapiRoutes({ app, store, webhooks, baseUrl }: RouteContext): void {
  const cs = getClerkStore(store);

  // Every FAPI response carries the requesting client, and hands its
  // credentials back the way that client's transport expects.
  const respond = async (
    c: Context<AppEnv>,
    resolved: ResolvedClient,
    response: unknown,
    embeds: { signIn?: Record<string, unknown>; signUp?: Record<string, unknown> } = {},
  ) => {
    writeClientCredentials(c, store, resolved);
    return c.json(
      await fapiResponse(response, store, baseUrl, resolved.client, clerkApiTokenVersion(c), embeds.signIn, embeds.signUp),
    );
  };

  // Dev browser init: each browser gets its own client. clerk-js stores the
  // token in the __clerk_db_jwt cookie and sends it on every FAPI request.
  app.post("/v1/dev_browser", (c) => {
    const client = createClient(store);
    c.header("Clerk-Db-Jwt", client.token);
    return c.json({ id: client.token });
  });

  // Environment (clerk-js sends GET or POST depending on version)
  const environmentHandler = async (c: Context<AppEnv>) =>
    respond(c, resolveClient(c, store), buildEnvironmentJson(baseUrl, getEmulatorConfig(store)));
  app.get("/v1/environment", environmentHandler);
  app.post("/v1/environment", environmentHandler);

  // Client
  const clientHandler = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const { client } = await fapiResponse(null, store, baseUrl, resolved.client, clerkApiTokenVersion(c));
    return respond(c, resolved, client);
  };
  app.get("/v1/client", clientHandler);
  app.post("/v1/client", clientHandler);

  // clerk-js's `createOrganization({ name, slug })`. As in Clerk, on a session of
  // the requesting browser's own client, and the creator becomes its admin.
  app.post("/v1/organizations", async (c) => {
    const resolved = resolveClient(c, store);
    const session = cs.sessions.findOneBy("clerk_id", c.req.query("_clerk_session_id") ?? "");
    if (!session || session.status !== "active" || session.client_id !== resolved.client.client_id) {
      return clerkError(c, 401, "authentication_invalid", "Unauthorized request");
    }
    const user = cs.users.findOneBy("clerk_id", session.user_id);
    if (!user) return clerkError(c, 401, "authentication_invalid", "Unauthorized request");

    const body = await readFapiBody(c);
    const name = (body.name ?? "").trim();
    if (!name) return clerkError(c, 422, "form_param_missing", "Enter a name.", undefined, { param_name: "name" });
    const slug =
      body.slug ||
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    if (cs.organizations.findOneBy("slug", slug)) {
      return clerkError(c, 422, "form_identifier_exists", "This slug is taken. Please try another.", undefined, {
        param_name: "slug",
      });
    }

    const now = nowUnix();
    const org = cs.organizations.insert({
      clerk_id: generateClerkId("org_"),
      name,
      slug,
      image_url: null,
      has_logo: false,
      members_count: 1,
      pending_invitations_count: 0,
      public_metadata: {},
      private_metadata: {},
      max_allowed_memberships: null,
      admin_delete_enabled: true,
      created_at_unix: now,
      updated_at_unix: now,
    });
    const membership = cs.memberships.insert({
      membership_id: generateClerkId("orgmem_"),
      org_id: org.clerk_id,
      user_id: user.clerk_id,
      role: "org:admin",
      permissions: defaultOrganizationPermissions("org:admin"),
      public_metadata: {},
      private_metadata: {},
      created_at_unix: now,
      updated_at_unix: now,
    });
    dispatchClerkEvent(webhooks, "organization.created", organizationResponse(org));
    dispatchClerkEvent(
      webhooks,
      "org_membership.created",
      membershipResponse(membership, org, user, cs.emailAddresses.findBy("user_id", user.clerk_id)),
    );
    return respond(c, resolved, fapiOrganizationJson(org));
  });

  // Sign-in: create
  app.post("/v1/client/sign_ins", async (c) => {
    const resolved = resolveClient(c, store);
    const body = await readFapiBody(c);

    // A sign-in token from the Backend API (sign-in-tokens.ts) signs its user in
    // outright: the ticket stands in for every factor.
    if (body.strategy === "ticket") {
      const ticketUserId = redeemSignInToken(store, body.ticket ?? "");
      const ticketUser = ticketUserId ? cs.users.findOneBy("clerk_id", ticketUserId) : undefined;
      if (!ticketUser) return fapiFormError(c, "ticket_invalid", "The ticket is invalid or has expired.");
      const ticketSignIn: PendingSignIn = {
        id: generateClerkId("sia_"),
        client: resolved.client,
        user: ticketUser,
        status: "needs_first_factor",
        createdSessionId: null,
        firstFactorVerification: { status: "verified", strategy: "ticket" },
        secondFactorVerification: null,
      };
      getSignIns(store).set(ticketSignIn.id, ticketSignIn);
      completeSignIn(store, ticketSignIn);
      const ticketJson = signInJson(cs, ticketSignIn);
      return respond(c, resolved, ticketJson, { signIn: ticketJson });
    }

    const identifier = (body.identifier as string) ?? "";

    // Clerk accepts an email address or a username as the identifier.
    const email = cs.emailAddresses.findOneBy("email_address", identifier);
    const user = email
      ? cs.users.findOneBy("clerk_id", email.user_id)
      : identifier
        ? cs.users.findOneBy("username", identifier)
        : undefined;
    if (!user) return fapiFormError(c, "form_identifier_not_found", "Couldn't find your account.");

    const signInId = generateClerkId("sia_");
    const signIn: PendingSignIn = {
      id: signInId,
      client: resolved.client,
      user,
      status: "needs_first_factor",
      createdSessionId: null,
      firstFactorVerification: null,
      secondFactorVerification: null,
    };
    getSignIns(store).set(signInId, signIn);

    // Combined flow: @clerk/react's future API (signIn.password()) sends the
    // password in the create call and expects completion in one request.
    const password = body.password as string | undefined;
    if (password !== undefined) {
      if (user.password_hash !== password) return fapiFormError(c, "form_password_incorrect", PASSWORD_INCORRECT);
      advanceAfterFirstFactor(store, signIn, "password");
    }

    const json = signInJson(cs, signIn);
    return respond(c, resolved, json, { signIn: json });
  });

  // Sign-in: prepare first factor (e.g. send email code)
  app.post("/v1/client/sign_ins/:signInId/prepare_first_factor", async (c) => {
    const signIn = getSignIns(store).get(c.req.param("signInId"));
    if (!signIn) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Sign-in not found");
    const resolved = resolveFlowClient(c, store, signIn.client);

    const body = await readFapiBody(c);
    const strategy = (body.strategy as string) ?? "email_code";
    signIn.firstFactorVerification = { status: "unverified", strategy };

    const json = signInJson(cs, signIn);
    return respond(c, resolved, json, { signIn: json });
  });

  // Sign-in: attempt first factor (password or email_code)
  app.post("/v1/client/sign_ins/:signInId/attempt_first_factor", async (c) => {
    const signIn = getSignIns(store).get(c.req.param("signInId"));
    if (!signIn) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Sign-in not found");
    const resolved = resolveFlowClient(c, store, signIn.client);

    const body = await readFapiBody(c);
    const strategy = (body.strategy as string) ?? "password";

    if (strategy === "password") {
      if (!signIn.user.password_enabled || signIn.user.password_hash !== (body.password as string)) {
        return fapiFormError(c, "form_password_incorrect", PASSWORD_INCORRECT);
      }
    } else if (strategy === "email_code") {
      if ((body.code as string) !== EMULATE_EMAIL_CODE) return fapiFormError(c, "form_code_incorrect", CODE_INCORRECT);
    } else {
      // Forthfoundry fork: any other strategy is refused. It used to fall through unchecked, so an
      // attempt naming a strategy the emulator does not check verified the first factor outright.
      return clerkError(c, 422, "strategy_for_user_invalid", `Strategy ${strategy} is not supported for this sign-in`);
    }

    advanceAfterFirstFactor(store, signIn, strategy);
    const json = signInJson(cs, signIn);
    return respond(c, resolved, json, { signIn: json });
  });

  // Sign-in: attempt second factor (TOTP MFA)
  app.post("/v1/client/sign_ins/:signInId/attempt_second_factor", async (c) => {
    const signIn = getSignIns(store).get(c.req.param("signInId"));
    if (!signIn) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Sign-in not found");
    // Only a sign-in whose first factor is verified may take a second; otherwise
    // the fixed TOTP code alone would sign anyone in, which Clerk refuses.
    if (signIn.status !== "needs_second_factor") {
      return clerkError(c, 422, "VERIFICATION_STRATEGY_NOT_VALID", "Sign-in is not awaiting a second factor");
    }
    const resolved = resolveFlowClient(c, store, signIn.client);

    const body = await readFapiBody(c);
    const strategy = (body.strategy as string) ?? "totp";
    if ((body.code as string) !== EMULATE_TOTP_CODE) return fapiFormError(c, "form_code_incorrect", CODE_INCORRECT);

    signIn.secondFactorVerification = { status: "verified", strategy };
    completeSignIn(store, signIn);
    const json = signInJson(cs, signIn);
    return respond(c, resolved, json, { signIn: json });
  });

  // Sign-up: create
  app.post("/v1/client/sign_ups", async (c) => {
    const resolved = resolveClient(c, store);
    const body = await readFapiBody(c);
    const emailAddress = (body.email_address as string) ?? "";

    if (!emailAddress) return fapiFormError(c, "form_param_missing", "email_address is required");
    if (cs.emailAddresses.findOneBy("email_address", emailAddress)) {
      return fapiFormError(c, "form_identifier_exists", "That email address is taken.");
    }

    const signUpId = generateClerkId("sua_");
    const signUp: PendingSignUp = {
      id: signUpId,
      client: resolved.client,
      email_address: emailAddress,
      password: (body.password as string) ?? null,
      first_name: (body.first_name as string) ?? null,
      last_name: (body.last_name as string) ?? null,
      emailVerification: null,
      status: "missing_requirements",
      createdSessionId: null,
    };
    getSignUps(store).set(signUpId, signUp);

    const json = signUpJson(signUp);
    return respond(c, resolved, json, { signUp: json });
  });

  // Sign-up: prepare verification (send email code)
  app.post("/v1/client/sign_ups/:signUpId/prepare_verification", async (c) => {
    const signUp = getSignUps(store).get(c.req.param("signUpId"));
    if (!signUp) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Sign-up not found");
    const resolved = resolveFlowClient(c, store, signUp.client);

    const body = await readFapiBody(c);
    signUp.emailVerification = { status: "unverified", strategy: (body.strategy as string) ?? "email_code" };

    const json = signUpJson(signUp);
    return respond(c, resolved, json, { signUp: json });
  });

  // Sign-up: attempt verification (verify email code, create the user)
  app.post("/v1/client/sign_ups/:signUpId/attempt_verification", async (c) => {
    const signUp = getSignUps(store).get(c.req.param("signUpId"));
    if (!signUp) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Sign-up not found");
    const resolved = resolveFlowClient(c, store, signUp.client);

    const body = await readFapiBody(c);
    if ((body.code as string) !== EMULATE_EMAIL_CODE) return fapiFormError(c, "form_code_incorrect", CODE_INCORRECT);

    signUp.emailVerification = { status: "verified", strategy: "email_code" };

    // Create the user + verified email, then an active session.
    const now = nowUnix();
    const clerkId = generateClerkId("user_");
    const user = cs.users.insert({
      clerk_id: clerkId,
      username: null,
      first_name: signUp.first_name,
      last_name: signUp.last_name,
      image_url: null,
      profile_image_url: null,
      external_id: null,
      primary_email_address_id: null,
      primary_phone_number_id: null,
      password_enabled: signUp.password !== null,
      password_hash: signUp.password,
      totp_enabled: false,
      backup_code_enabled: false,
      two_factor_enabled: false,
      banned: false,
      locked: false,
      public_metadata: {},
      private_metadata: {},
      unsafe_metadata: {},
      last_active_at: null,
      last_sign_in_at: null,
      created_at_unix: now,
      updated_at_unix: now,
    });
    const emailRec = cs.emailAddresses.insert({
      email_id: generateClerkId("idn_"),
      email_address: signUp.email_address,
      user_id: clerkId,
      verification_status: "verified",
      verification_strategy: "email_code",
      is_primary: true,
      reserved: false,
      created_at_unix: now,
      updated_at_unix: now,
    });
    cs.users.update(user.id, { primary_email_address_id: emailRec.email_id });

    const session = cs.sessions.insert({
      clerk_id: generateClerkId("sess_"),
      user_id: clerkId,
      client_id: signUp.client.client_id,
      status: "active",
      last_active_at: now,
      expire_at: now + 86400,
      abandon_at: now + 604800,
      created_at_unix: now,
      updated_at_unix: now,
    });
    touchClient(store, signUp.client, { last_active_session_id: session.clerk_id });

    signUp.status = "complete";
    signUp.createdSessionId = session.clerk_id;

    // Real Clerk fires user.created when a user registers via the frontend (FAPI),
    // not just via the Backend API. See clerk.com/docs/webhooks — user.created
    // "triggers when a new user registers in the app".
    const created = cs.users.findOneBy("clerk_id", clerkId)!;
    dispatchClerkEvent(webhooks, "user.created", userResponse(created, cs.emailAddresses.findBy("user_id", clerkId)));

    const json = signUpJson(signUp);
    return respond(c, resolved, json, { signUp: json });
  });

  // clerk-js's `organization.reload()`. As in Clerk, only for a member, on a
  // session of the requesting browser's own client.
  app.get("/v1/organizations/:orgId", async (c) => {
    const resolved = resolveClient(c, store);
    const session = cs.sessions.findOneBy("clerk_id", c.req.query("_clerk_session_id") ?? "");
    if (!session || session.status !== "active" || session.client_id !== resolved.client.client_id) {
      return clerkError(c, 401, "authentication_invalid", "Unauthorized request");
    }
    const org = cs.organizations.findOneBy("clerk_id", c.req.param("orgId"));
    const isMember = org && cs.memberships.findBy("user_id", session.user_id).some((m) => m.org_id === org.clerk_id);
    if (!org || !isMember) return clerkError(c, 404, "resource_not_found", "Organization not found");
    return respond(c, resolved, fapiOrganizationJson(org));
  });

  // FAPI session token creation
  app.post("/v1/client/sessions/:sessionId/tokens", async (c) => {
    const sessionId = c.req.param("sessionId");
    const session = cs.sessions.findOneBy("clerk_id", sessionId);
    if (!session || session.status !== "active") return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Session not found");

    const user = cs.users.findOneBy("clerk_id", session.user_id);
    if (!user) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "User not found");

    // The session's active organization, or the one `getToken({ organizationId })`
    // names ("" for the personal account) without making it active.
    const body = await readFapiBody(c);
    const orgOverride = "organization_id" in body ? body.organization_id || null : undefined;
    const jwt = await createSessionToken(
      store,
      user,
      sessionId,
      baseUrl,
      resolveSessionOrgClaims(cs, user, session, orgOverride),
      clerkApiTokenVersion(c),
    );

    cs.sessions.update(session.id, { last_active_at: nowUnix() });

    return c.json({ object: "token", jwt });
  });

  // Session touch: clerk-js's setActive. `setActive({ organization })` sends
  // `active_organization_id` ("" for the personal account), which the session
  // keeps and its tokens carry from then on.
  app.post("/v1/client/sessions/:sessionId/touch", async (c) => {
    const resolved = resolveClient(c, store);
    const sessionId = c.req.param("sessionId");
    const session = cs.sessions.findOneBy("clerk_id", sessionId);
    if (!session) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Session not found");

    const body = await readFapiBody(c);
    const user = cs.users.findOneBy("clerk_id", session.user_id);
    const effectiveOrgId = user ? (resolveSessionOrgClaims(cs, user, session).orgId ?? null) : null;
    const requestedOrgId = "active_organization_id" in body ? body.active_organization_id || null : undefined;
    const switched = requestedOrgId !== undefined && requestedOrgId !== effectiveOrgId;

    const patch: Partial<ClerkSession> = { last_active_at: nowUnix() };
    if (switched) patch.last_active_organization_id = requestedOrgId;
    cs.sessions.update(session.id, patch);

    // Switching the active session doesn't change which sessions exist, so
    // __client_uat stays put. Switching organization does move it on, so a
    // server holding a __session minted for the old organization refreshes it
    // instead of trusting it. Only a real switch moves it: a touch that keeps
    // the organization would otherwise leave every other tab's token older
    // than __client_uat.
    if (switched) touchClient(store, resolved.client, { last_active_session_id: sessionId });
    else cs.clients.update(resolved.client.id, { last_active_session_id: sessionId });

    // clerk-js's setActive reads the touched Session resource from `response`.
    const updated = cs.sessions.findOneBy("clerk_id", sessionId)!;
    const sessionJson = await buildSessionJson(store, baseUrl, updated, clerkApiTokenVersion(c));
    return respond(c, resolved, sessionJson);
  });

  // Sign out of all of this client's sessions — clerk-js sends DELETE
  // /v1/client/sessions (delivered as POST with ?_method=DELETE due to a Safari
  // CORS workaround).
  const removeAllSessionsHandler = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const now = nowUnix();
    for (const s of activeSessionsForClient(store, resolved.client)) {
      cs.sessions.update(s.id, { status: "ended", updated_at_unix: now });
    }
    touchClient(store, resolved.client, { last_active_session_id: null });
    const { client } = await fapiResponse(null, store, baseUrl, resolved.client, clerkApiTokenVersion(c));
    return respond(c, resolved, client);
  };
  app.post("/v1/client/sessions", removeAllSessionsHandler);
  app.delete("/v1/client/sessions", removeAllSessionsHandler);

  // clerk-js's `organization.update({ name, slug })`: a PATCH, sent as POST with
  // `_method=PATCH`. As in Clerk, only a member holding `org:sys_profile:manage`
  // may, on a session of the requesting browser's own client.
  const updateOrganizationHandler = async (c: Context<AppEnv>) => {
    const method = (c.req.query("_method") ?? c.req.method).toUpperCase();
    if (method !== "PATCH") return clerkError(c, 405, "method_not_allowed", "Method not allowed");
    const resolved = resolveClient(c, store);
    const session = cs.sessions.findOneBy("clerk_id", c.req.query("_clerk_session_id") ?? "");
    if (!session || session.status !== "active" || session.client_id !== resolved.client.client_id) {
      return clerkError(c, 401, "authentication_invalid", "Unauthorized request");
    }
    const org = cs.organizations.findOneBy("clerk_id", c.req.param("orgId") ?? "");
    const membership = org
      ? cs.memberships.findBy("user_id", session.user_id).find((m) => m.org_id === org.clerk_id)
      : undefined;
    if (!org || !membership) return clerkError(c, 404, "resource_not_found", "Organization not found");
    if (!membership.permissions.includes("org:sys_profile:manage")) {
      return clerkError(c, 403, "authorization_invalid", "You are not authorized to perform this request");
    }

    const body = await readFapiBody(c);
    const patch: Record<string, unknown> = { updated_at_unix: nowUnix() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.slug !== undefined) {
      const holder = cs.organizations.findOneBy("slug", body.slug);
      if (holder && holder.clerk_id !== org.clerk_id) {
        return fapiFormError(c, "form_identifier_exists", "This slug is taken. Please try another.");
      }
      patch.slug = body.slug;
    }
    cs.organizations.update(org.id, patch);
    const updated = cs.organizations.findOneBy("clerk_id", org.clerk_id)!;
    dispatchClerkEvent(webhooks, "organization.updated", organizationResponse(updated));
    return respond(c, resolved, fapiOrganizationJson(updated));
  };
  app.post("/v1/organizations/:orgId", updateOrganizationHandler);
  app.patch("/v1/organizations/:orgId", updateOrganizationHandler);

  // Single session end (sign out of one session)
  const endSessionHandler = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const sessionId = c.req.param("sessionId")!;
    const session = cs.sessions.findOneBy("clerk_id", sessionId);
    if (!session) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Session not found");

    cs.sessions.update(session.id, { status: "ended", updated_at_unix: nowUnix() });
    touchClient(store, resolved.client);

    return respond(c, resolved, { object: "session", id: sessionId, status: "ended" });
  };
  app.delete("/v1/client/sessions/:sessionId", endSessionHandler);
  app.post("/v1/client/sessions/:sessionId/end", endSessionHandler);
  app.post("/v1/client/sessions/:sessionId/remove", endSessionHandler);

  // clerk-js's `organization.getMemberships({ role })`. As in Clerk, only for a
  // member, on a session of the requesting browser's own client.
  app.get("/v1/organizations/:orgId/memberships", async (c) => {
    const resolved = resolveClient(c, store);
    const session = cs.sessions.findOneBy("clerk_id", c.req.query("_clerk_session_id") ?? "");
    if (!session || session.status !== "active" || session.client_id !== resolved.client.client_id) {
      return clerkError(c, 401, "authentication_invalid", "Unauthorized request");
    }
    const org = cs.organizations.findOneBy("clerk_id", c.req.param("orgId"));
    const memberships = org ? cs.memberships.findBy("org_id", org.clerk_id) : [];
    if (!org || !memberships.some((m) => m.user_id === session.user_id)) {
      return clerkError(c, 404, "resource_not_found", "Organization not found");
    }
    // clerk-js sends `role[]`; other callers may send `role`.
    const roles = [...(c.req.queries("role[]") ?? []), ...(c.req.queries("role") ?? [])];
    const matching = memberships.filter((m) => roles.length === 0 || roles.includes(m.role));
    const { limit, offset } = parsePagination(c);
    const data = matching.slice(offset, offset + limit).map((m) => {
      const user = cs.users.findOneBy("clerk_id", m.user_id);
      const emails = user ? cs.emailAddresses.findBy("user_id", user.clerk_id) : [];
      const primary = emails.find((e) => e.is_primary) ?? emails[0];
      return {
        ...fapiMembershipJson(cs, m),
        public_user_data: {
          user_id: m.user_id,
          identifier: primary?.email_address ?? user?.username ?? m.user_id,
          first_name: user?.first_name ?? null,
          last_name: user?.last_name ?? null,
          image_url: user?.image_url ?? `https://img.clerk.com/preview?seed=${m.user_id}`,
          has_image: Boolean(user?.image_url),
        },
      };
    });
    return respond(c, resolved, { data, total_count: matching.length });
  });

  // User's organization memberships (FAPI path)
  app.get("/v1/me/organization_memberships", async (c) => {
    const resolved = resolveClient(c, store);
    const empty = { data: [], total_count: 0 };
    const sessionId = c.req.query("_clerk_session_id");
    if (!sessionId) return respond(c, resolved, empty);

    const session = cs.sessions.findOneBy("clerk_id", sessionId);
    if (!session) return respond(c, resolved, empty);

    const data = cs.memberships
      .findBy("user_id", session.user_id)
      .map((m) => fapiMembershipJson(cs, m))
      .filter((m): m is Record<string, unknown> => m !== null);

    return respond(c, resolved, { data, total_count: data.length });
  });

  // clerk-js's organization switcher loads these beside the memberships. The
  // emulator has no invitations to the user, domain suggestions or membership
  // requests to report, so each is an empty list rather than a 404.
  const emptyList = (c: Context<AppEnv>) => respond(c, resolveClient(c, store), { data: [], total_count: 0 });
  app.get("/v1/me/organization_invitations", emptyList);
  app.get("/v1/me/organization_suggestions", emptyList);
  app.get("/v1/organizations/:orgId/membership_requests", emptyList);
}
