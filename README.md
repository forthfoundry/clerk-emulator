<p align="center">
  <img src="https://raw.githubusercontent.com/pjsny/clerk-emulator/main/assets/banner.png" alt="clerk-emulator — local, offline, in-memory" width="820" />
</p>

<p align="center">
  <a href="https://github.com/pjsny/clerk-emulator/actions/workflows/ci.yml"><img src="https://github.com/pjsny/clerk-emulator/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/clerk-emulator"><img src="https://img.shields.io/npm/v/clerk-emulator" alt="npm" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0" /></a>
  <a href="https://socket.dev/npm/package/clerk-emulator"><img src="https://socket.dev/api/badge/npm/package/clerk-emulator" alt="Socket" /></a>
</p>

# clerk-emulator

A local, offline emulator for [Clerk](https://clerk.com)'s Backend API (BAPI) and Frontend API (FAPI). Develop and test Clerk auth with no network, no cloud instance, and no rate limits — it signs real JWTs, so `@clerk/backend` and `clerk-js` work against it unmodified. Built on [Hono](https://hono.dev); state is in-memory and resets every run.

## Install

```bash
npm install --save-dev clerk-emulator
```

### Run it with Docker

This fork, [forthfoundry/clerk-emulator](https://github.com/forthfoundry/clerk-emulator), is published only as a container image, `ghcr.io/forthfoundry/clerk-emulator`, tagged with each version (`latest` follows the newest). It carries its dependencies, the clerk-js and `@clerk/ui` bundles it serves included, so it runs with no network:

```bash
docker run --rm -p 4000:4000 ghcr.io/forthfoundry/clerk-emulator:1.3.0
```

Arguments go to the CLI, and the environment variables below configure it. To keep state across restarts, mount a volume at `/data` and pass `--persist /data/clerk.json`. In a compose file:

```yaml
services:
  clerk:
    image: ghcr.io/forthfoundry/clerk-emulator:1.3.0
    command: ["--persist", "/data/clerk.json"]
    ports:
      - "4000:4000"
    volumes:
      - clerk-data:/data

volumes:
  clerk-data:
```

`publish.yml` builds and pushes it, for `linux/amd64` and `linux/arm64`, when a new version reaches `main`. The rest of this README is upstream's, for its npm package.

## Quick start

Run the server:

```bash
npx clerk-emulator
# Backend API:  http://localhost:4000
# Secret key:   sk_test_emulate
```

Configure via env: `PORT`, `HOST`, `CLERK_SECRET_KEY`, `CLERK_MACHINE_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SIGN_IN_URL`, `CLERK_SIGN_UP_URL`. Add `--persist <file>` (or `CLERK_PERSIST`) to keep state across restarts, and `--seed <file>` (or `CLERK_SEED`) to seed from a JSON [`ClerkSeedConfig`](./src/index.ts) instead of the default fixtures:

```json
{
  "users": [
    {
      "clerk_id": "user_2f6K9jIXfKxKKJGpSlfHqpm5x95",
      "username": "dev",
      "email_addresses": ["dev@example.com"],
      "password": "supersecret123",
      "public_metadata": { "role": "admin" }
    }
  ],
  "webhooks": [{ "url": "http://localhost:3000/api/webhooks/clerk", "secret": "whsec_..." }]
}
```

`CLERK_PUBLISHABLE_KEY` should be the key your app uses (default `pk_test_ZW11bGF0ZS5leGFtcGxlLmNvbSQ`): Clerk names cookies with a suffix derived from it, so the cookies the emulator sets only line up when it matches. Webhooks with a `whsec_` secret are signed with Svix headers like Clerk's, so `verifyWebhook` and `svix` accept them; `CLERK_WEBHOOK_URL` + `CLERK_WEBHOOK_SECRET` register one from the environment.

Every role holds only Clerk's `org:sys_*` permissions. To give the admin role the custom permissions your instance grants it in the Clerk dashboard, list them in `CLERK_EMULATOR_ADMIN_PERMISSIONS` (comma-separated, e.g. `org:billing:manage,org:reports:read`); memberships written after that carry them.

Point the backend SDK at it:

```ts
import { createClerkClient } from "@clerk/backend";

const clerk = createClerkClient({ secretKey: "sk_test_emulate", apiUrl: "http://localhost:4000" });
await clerk.users.createUser({ emailAddress: ["dev@example.com"], password: "supersecret123" });
```

Or run it in-process for tests (no separate server):

```ts
import { createServer, clerkPlugin } from "clerk-emulator";

const { app } = createServer(clerkPlugin, {
  tokens: { sk_test_emulate: { login: "admin", id: 1, scopes: [] } },
});
const res = await app.request("/v1/users", { headers: { Authorization: "Bearer sk_test_emulate" } });
```

`app` is a [Hono](https://hono.dev) app — call `app.request(...)` in-memory, or `serve({ fetch: app.fetch, port })` (`@hono/node-server`) to bind a port.

Point the frontend (clerk-js) at it: set a **relative** `proxyUrl` so clerk-js sends Frontend API calls to a path your dev server forwards to the emulator (clerk-js forces `https` on _absolute_ proxy URLs, so it must be relative). The emulator serves the clerk-js bundle at that path too. It ships `@clerk/clerk-js` 6.39.0 and `@clerk/ui` 1.40.0 and serves them with no network for any version they satisfy, which includes clerk-js 6's default `@6`. Pin another `clerkJSVersion` and the emulator fetches that version from jsDelivr.

```tsx
// React entry
<ClerkProvider publishableKey="pk_test_..." proxyUrl="/__clerk">
```

```ts
// vite.config.ts — forward the proxy path to the emulator
server: {
  proxy: {
    "/__clerk": { target: "http://localhost:4000", changeOrigin: true, rewrite: (p) => p.replace(/^\/__clerk/, "") },
  },
}
```

Vanilla clerk-js is the same idea: `new Clerk(pk, { proxyUrl: "/__clerk" })`. See [`e2e/`](./e2e) for complete React, `@clerk/clerk-react`, and vanilla setups.

### Sign-in and sign-up pages

The emulator serves its own `/sign-in` and `/sign-up`, clerk-js's `<SignIn>` and `<SignUp>` on its own origin, in place of Clerk's hosted Account Portal, and its environment names them as the instance's sign-in and sign-up URLs (`http://localhost:4000/sign-in` by default). So an app that sets no sign-in URL of its own works as it does against Clerk: `<SignInButton>` and `redirectToSignIn()` send the visitor there, and they come back to `redirect_url` signed in. clerk-js carries the dev browser token across in the URL, as it does for a Clerk development instance. Set `CLERK_SIGN_IN_URL` and `CLERK_SIGN_UP_URL` to name other pages (an app's own `/sign-in`, or the emulator's at another address); an app's own `signInUrl` option wins over either.

Without `--seed`, the emulator starts with these accounts. Every verification code, an email code or a second factor, is `424242`; the emulator sends no email.

| Account | Password | Organization |
|---|---|---|
| `alice@example.com` | `alice123` | Acme Corp, admin |
| `bob@example.com` | none: signs in with an email code | Acme Corp, member |
| `mfa@example.com` | `mfa12345`, then a TOTP code | none |
| `test@example.com` | `test_password` | none |

The sign-in page also carries an account picker, marked as the emulator's: choose any account, a new sign-up included, and be signed in as it with no password or code, a second factor included. It is a debugging shortcut with no counterpart on Clerk's own pages, beside the usual sign-in form rather than in its place. It signs in with a one-time sign-in token, as `signInTokens.createSignInToken` does, and answers only the emulator's own page.

### Next.js (`@clerk/nextjs`)

`clerkMiddleware` and `auth()` work against the emulator, including the handshake the middleware uses to refresh missing or stale cookies. Two differences from the client-only setup:

- The proxy URL must be **absolute**: the server resolves a relative one against `window`. As clerk-js upgrades absolute proxy URLs to `https`, run the dev server over https (`next dev --experimental-https`).
- Point the server SDK at the emulator. Sign-in goes to the emulator's own pages unless you set your own, as below.

```bash
# .env.local
CLERK_SECRET_KEY=sk_test_emulate
CLERK_API_URL=http://localhost:4000
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_ZW11bGF0ZS5leGFtcGxlLmNvbSQ
NEXT_PUBLIC_CLERK_PROXY_URL=https://localhost:3000/__clerk
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
```

```js
// next.config.mjs
async rewrites() {
  return [{ source: "/__clerk/:path*", destination: "http://localhost:4000/:path*" }];
},
```

### Clients and sessions

Each browser or app install gets its own client, as with real Clerk, so two browsers can be signed in as different users. The emulator identifies a client the way Clerk does: by the dev browser token clerk-js sends (`__clerk_db_jwt`), the `__client` cookie it sets on its own responses, or, for native apps, the `Authorization` header. Behind a same-origin proxy it also sets `__client_uat` and, for a development key, `__clerk_db_jwt`, so the backend SDKs see a consistent signed-in state.

## What's supported

| Capability | Details |
|---|---|
| Users & email addresses | full CRUD, ban / lock, metadata, verify password |
| Organizations | CRUD, memberships, invitations, domains |
| Sessions & tokens | session CRUD, JWT minting, v1/v2 negotiation (`clerk-api-version` / `__clerk_api_version`) |
| M2M tokens | create, verify, revoke |
| OAuth 2.0 / OIDC | authorize, token, userinfo, JWKS |
| Frontend API (FAPI) | sign-in (email or username), MFA (TOTP), sign-up, per-browser and native clients |
| Account Portal | `/sign-in` and `/sign-up` pages (clerk-js's `<SignIn>` and `<SignUp>`) |
| Handshake | `GET /v1/client/handshake` (nonce and token formats), `GET /v1/clients/handshake_payload` |
| Webhooks | Clerk-shaped resource events, Svix-signed for `whsec_` secrets |
| Testing tokens | `@clerk/testing` compatible — `POST /v1/testing_tokens`, `__clerk_testing_token` |
| Sign-in tokens | `POST /v1/sign_in_tokens` (`createSignInToken`), redeemed once by a FAPI sign-in with `strategy=ticket` |
| _Out of scope_ | social sign-in, passkeys, SAML / enterprise SSO, multi-session, billing, profile management |

## Compatibility

Verified in CI against:

| Surface | SDK | Versions | Clerk core |
|---|---|---|---|
| Frontend (React) | `@clerk/react` | latest 6.x | Core 3 (Active) |
| Frontend (React) | `@clerk/clerk-react` | latest 5.x | Core 2 (LTS) |
| Frontend (vanilla) | `@clerk/clerk-js` | latest 5.x, 6.x | Core 2 (LTS), Core 3 |
| Backend | `@clerk/backend` | latest 2.x, 3.x | Core 3 |
| Full stack | `@clerk/nextjs` | 6.x (manually, sign-in through `clerkMiddleware` and `auth()`) | Core 2 |
| Runtime | Node.js | 20, 22, 24 | — |

Not yet tested: `@clerk/backend` 0.x (Core 2 LTS, pre-Core-3 API). `@clerk/nextjs` has no CI cell yet.

## Tests

```bash
npm test             # unit + integration (Node, against a real server)
cd e2e && npm test   # browser e2e (Playwright, real clerk-js)
```

| Layer | Covers |
|---|---|
| Browser e2e — Playwright + clerk-js | sign-in (password / email-code / MFA-TOTP), sign-up, org listing |
| SDK e2e — `@clerk/backend` over HTTP | admin lifecycle: users, organizations, memberships, invitations, domains, M2M |
| HTTP integration — raw requests | OAuth / OIDC, webhooks, session-token v1/v2 negotiation |

Browser e2e and the backend SDK run across the version matrix in [Compatibility](#compatibility). See [`docs/testing.md`](./docs/testing.md) for Playwright/Cypress (`@clerk/testing`), backend-SDK, and in-process setups.

## License & attribution

[Apache-2.0](./LICENSE). The framework under `src/framework/` is adapted from [`vercel-labs/emulate`](https://github.com/vercel-labs/emulate) (Apache-2.0) with its HTTP layer swapped for Hono — see [`NOTICE`](./NOTICE).

"Clerk" is a trademark of Clerk, Inc. This is an independent, unofficial tool — not affiliated with, endorsed by, or sponsored by Clerk, Inc.
