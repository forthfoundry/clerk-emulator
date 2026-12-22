# Changelog

## 1.4.1

### Patch Changes

- fc7bb89: Update locked dependencies with known security advisories. The container image now carries `hono` 4.13.27 and `@hono/node-server` 2.1.13.

## 1.4.0

### Minor Changes

- 5a9e5c1: The sign-in page has an account picker, a debugging shortcut marked as the emulator's own: choose any of the emulator's accounts and be signed in as it with no password or code. It sits beside clerk-js's `<SignIn>`, which works as before.

  A user without a password is offered the email code alone, as Clerk does, rather than a password step they could not pass. A first-factor attempt with a strategy the emulator does not check is now refused, where it used to verify the first factor outright.

## 1.3.0

### Minor Changes

- 25537ab: Serve `/sign-in` and `/sign-up` pages in place of Clerk's hosted Account Portal: clerk-js's `<SignIn>` and `<SignUp>`, from the bundles the emulator carries, sending the visitor back to `redirect_url` signed in. The environment now names them as the instance's sign-in and sign-up URLs (`http://localhost:4000/sign-in` by default) rather than the app's relative `/sign-in` and `/sign-up`, so an app with no sign-in pages of its own works as it does against Clerk. Set `CLERK_SIGN_IN_URL` and `CLERK_SIGN_UP_URL` to keep sending visitors to the app's own pages. The Frontend API is also answered under `/__clerk`, for the pages' clerk-js.

## 1.2.0

### Minor Changes

- d364319: `CLERK_EMULATOR_ADMIN_PERMISSIONS` (comma-separated `org:<feature>:<permission>`) gives the organization admin role the custom permissions a Clerk dashboard would grant it, on top of the system ones. Members are unchanged.
- b958808: Serve clerk-js offline: `@clerk/clerk-js` 6.39.0 and `@clerk/ui` 1.40.0 are now dependencies, and `/npm/@clerk/{clerk-js,ui}@<version>/…` answers from them for any version they satisfy (clerk-js 6's default `@6` included). Any other version is still proxied from jsDelivr.
- 2d813df: Answer clerk-js's `createOrganization()`: the Frontend API's `POST /v1/organizations` creates an organization on a session of the requesting browser's own client, with its creator as admin, and sends `organization.created` and `org_membership.created`.
- dea2060: Answer clerk-js's `organization.getMemberships()`: the Frontend API's `GET /v1/organizations/:orgId/memberships` lists an organization's memberships, with each member's public user data, to a member on a session of the requesting browser's own client, filtered by `role[]` (or `role`) and paged by `limit` and `offset`.
- b572cd0: Answer clerk-js's `organization.reload()`: the Frontend API's `GET /v1/organizations/:orgId` returns an organization to a member, on a session of the requesting browser's own client.
- adc3ae3: clerk-js's `organization.update({ name, slug })` works: the Frontend API answers `PATCH /v1/organizations/:orgId` (or `POST` with `_method=PATCH`) for a member holding `org:sys_profile:manage`, on the browser's own session, refuses a slug another organization holds, and sends `organization.updated`. The Backend API's update is unchanged for requests with a secret key.
- d44f35a: `setActive({ organization })` changes the session's active organization: the session keeps it, its tokens (FAPI, Backend API and the handshake's) carry it, and the client's `__client_uat` moves on. `getToken({ organizationId })` mints a token for another organization without switching to it. A session that never chose one still carries the user's first membership.
- 6917d06: Sign-in tokens: Backend API `POST /v1/sign_in_tokens` (`signInTokens.createSignInToken`) mints a one-time ticket for a user, and a FAPI sign-in with `strategy=ticket` redeems it and signs that user in on the redeeming browser.

### Patch Changes

- 2e26a29: Only requests made with a key are rate limited. Anonymous requests, which include every browser's Frontend API calls, no longer share one budget of 5000 an hour that a parallel browser test suite exhausts.
- a9d6a37: Users carry `create_organization_enabled: true` and `create_organizations_limit: null`, as on an instance with organization creation enabled, so clerk-js's `<OrganizationList>` shows its "Create organization" action.
- 826d687: `GET /v1/organizations/:orgId/memberships` answers Clerk's paginated `{ data, total_count }` instead of a bare array, so `getOrganizationMembershipList()`'s `data` and `totalCount` are filled in.
- 2f6d8fb: `attempt_second_factor` answers 422 unless the sign-in is waiting for a second factor, so a sign-in can no longer skip its first factor, or mint another session after completing, with the fixed TOTP code.
- c4ff6ae: FAPI answers the lists clerk-js's organization switcher loads (`/v1/me/organization_invitations`, `/v1/me/organization_suggestions`, `/v1/organizations/:orgId/membership_requests`) with an empty list instead of a 404.
- a7955d9: `GET /v1/users` honours the `user_id` and `organization_id` filters (`getUserList({ userId, organizationId })`), instead of ignoring them and answering the newest users.
- d4d374e: v2 session tokens encode organization permissions as Clerk does (`fea`, with `o.per` and `o.fpm` bitmasks), so `@clerk/backend`'s `auth().has({ permission })` and `orgPermissions` see them. System permissions are left out of the token, as Clerk leaves them out.

## 1.1.0

### Minor Changes

- a909a72: Make the emulator work behind `@clerk/nextjs`'s `clerkMiddleware`:

  - Each browser or native app gets its own FAPI client, identified by its dev browser token, a `__client` cookie or the `Authorization` header, instead of one global client holding every session.
  - Implement the handshake (`GET /v1/client/handshake`, nonce and token formats, and `GET /v1/clients/handshake_payload`), with Clerk's suffixed cookie names.
  - Set `__client_uat` (and `__clerk_db_jwt` for development keys) on FAPI responses.
  - Derive the signing key's `kid` from the key, so SDKs refetch JWKS after the emulator restarts instead of rejecting tokens.
  - Sign webhooks with Svix headers for `whsec_` secrets, and wrap events in Clerk's envelope.
  - CLI: `--seed <file>` / `CLERK_SEED`, `CLERK_PUBLISHABLE_KEY`, `CLERK_WEBHOOK_URL` / `CLERK_WEBHOOK_SECRET`.
  - Sign in with a username as well as an email address; add the `end` and `remove` session actions.

### Patch Changes

- 9665fbd: Mark session tokens with Clerk's session `cat` header, so `@clerk/backend` 2.33.9+ and 3.16.9+ accept them instead of rejecting them as `token-type-mismatch`.

## 1.0.1

### Patch Changes

- 5b8d6f6: Include the Apache-2.0 `NOTICE` (and `CHANGELOG`) in the published package, and make the clerk-js bundle proxy resilient to transient CDN failures (retry with a per-attempt timeout + in-memory cache).

## 1.0.0

Initial release.

### Backend API (BAPI)

- Users — full CRUD, ban / unban, lock / unlock, public/private metadata, verify password.
- Email addresses — CRUD.
- Organizations — CRUD and metadata.
- Organization memberships — add, list, update role, remove.
- Invitations — create, list, revoke, bulk.
- Organization domains — CRUD.
- Sessions and session tokens, with **v1/v2 negotiation** from the `clerk-api-version`
  header or `__clerk_api_version` query param (v2 for API version `2025-04-10`+).
- Machine-to-machine (M2M) tokens — create, verify, revoke.
- OAuth 2.0 / OIDC — authorize, token, userinfo, JWKS, OpenID configuration.
- Webhooks — emits Clerk-shaped resource events.
- `authenticateRequest` / `verifyToken` work against the emulator (real RSA-signed JWTs).

### Frontend API (FAPI)

- Sign-in (password, email code), MFA (TOTP), and sign-up flows.
- `environment`, `client`, and dev-browser endpoints; clerk-js bundle proxy.

### Testing & tooling

- **`@clerk/testing` compatible** — `POST /v1/testing_tokens` and the
  `__clerk_testing_token` query param are supported, so existing `@clerk/testing`
  Playwright/Cypress suites run against the emulator.
- `--persist <file>` (or `CLERK_PERSIST`) keeps the in-memory store on disk across restarts.
- CLI (`clerk-emulator`) with seeded fixtures; programmatic `createServer(clerkPlugin)`.

### Internals

- Built on [Hono](https://hono.dev); only runtime dependencies are `hono`,
  `@hono/node-server`, and `jose`. Framework adapted from
  [`vercel-labs/emulate`](https://github.com/vercel-labs/emulate) (Apache-2.0).
- CI: unit + HTTP-integration on Node 20/22/24; browser e2e against `@clerk/react` 6,
  `@clerk/clerk-react` 5, and vanilla `@clerk/clerk-js` 5/6; backend SDK matrix across
  `@clerk/backend` 2.x/3.x.
