import type { Context } from "hono";
import type { AppEnv, RouteContext, Store } from "../framework/index.js";
import { escapeAttr, escapeHtml } from "../framework/ui.js";
import { clerkError, readJsonBody } from "../route-helpers.js";
import { getClerkStore } from "../store.js";
import { findLocalPackage } from "./clerk-js-proxy.js";
import { getEmulatorConfig } from "./fapi-client.js";
import { mintSignInToken } from "./sign-in-tokens.js";

// Forthfoundry fork: a stand-in for Clerk's hosted Account Portal, the sign-in and sign-up pages
// Clerk serves for an instance on its own domain (accounts.<domain>). An app that sets no
// `signInUrl` sends its visitors there (`<SignInButton>`, `redirectToSignIn()`), with the page to
// come back to in `redirect_url`. The environment's `display_config` names these pages
// (`fapi-environment.ts`), so an app runs against the emulator with no sign-in pages of its own,
// as it does against Clerk.
//
// Each page is clerk-js's own `<SignIn>` or `<SignUp>`, from the bundles the emulator carries
// (`clerk-js-proxy.ts`), so it needs no network. Its clerk-js calls the Frontend API on this
// origin through `PORTAL_FAPI_PATH`: clerk-js upgrades an absolute proxy URL to https, so only a
// relative one keeps it on the emulator's plain http.
//
// The session carries over to the app as it does with a development instance on Clerk: clerk-js
// puts its dev browser token (`__clerk_db_jwt`) in the URL when it redirects to another origin, in
// both directions, so the portal and the app share one client. Cookies ignore ports, so on
// localhost they would share it anyway.

/** Where the portal's clerk-js reaches this emulator's Frontend API: an alias of `/`. */
export const PORTAL_FAPI_PATH = "/__clerk";

// The sign-in page's account picker, a debugging aid of the emulator's own that Clerk's Account
// Portal has no counterpart to: choose one of the emulator's users and be signed in as them, with
// no password or code. The page says plainly that it is the emulator's, so nobody takes it for part
// of the app. It sits beside clerk-js's `<SignIn>`, which works as before.
//
// It signs in the way a test hands a provisioned user to a browser: this route mints a one-time
// sign-in token (sign-in-tokens.ts), and the page's clerk-js redeems it with `strategy=ticket`,
// which signs the user in outright, a second factor included. The emulator's Backend API, whose
// secret key is public, could mint the same ticket, so the route opens nothing that was closed.
// It does answer only the emulator's own page: every other route answers any origin (`cors()` in
// server.ts), and this one would otherwise hand a ticket to any page a developer had open.

/** Mints a ticket for the account picker on the sign-in page. */
export const ACCOUNT_PICKER_TICKET_PATH = "/sign-in/__emulator/ticket";

/** Long enough to redeem at once, and no longer: the page redeems it as soon as it has it. */
const PICKER_TICKET_SECONDS = 60;

const COMPONENTS = {
  "sign-in": { title: "Sign in", mount: "mountSignIn" },
  "sign-up": { title: "Sign up", mount: "mountSignUp" },
} as const;

type PortalPage = keyof typeof COMPONENTS;

export function accountPortalRoutes({ app, store }: RouteContext): void {
  // The Frontend API again under PORTAL_FAPI_PATH, for the portal's clerk-js: the same request,
  // with the prefix taken off, answered by the routes registered for `/`.
  app.all(`${PORTAL_FAPI_PATH}/*`, (c) => {
    const url = new URL(c.req.url);
    url.pathname = url.pathname.slice(PORTAL_FAPI_PATH.length) || "/";
    return app.fetch(new Request(url, c.req.raw), c.env);
  });

  app.post(ACCOUNT_PICKER_TICKET_PATH, async (c) => {
    // A browser sends Origin on every POST it makes with fetch, so a request from another page
    // names that page, and one with no Origin did not come from a browser page at all.
    if (c.req.header("origin") !== new URL(c.req.url).origin) {
      return clerkError(c, 403, "origin_invalid", "Only the emulator's sign-in page may sign in as an account");
    }
    const body = await readJsonBody(c);
    const userId = typeof body.user_id === "string" ? body.user_id : "";
    if (!pickableAccounts(store).some((account) => account.id === userId)) {
      return clerkError(c, 404, "RESOURCE_NOT_FOUND", "User not found");
    }
    return c.json({ ticket: mintSignInToken(store, userId, PICKER_TICKET_SECONDS).token });
  });

  const page = (name: PortalPage) => (c: Context<AppEnv>) =>
    c.html(portalHtml(name, getEmulatorConfig(store).publishableKey, name === "sign-in" ? pickableAccounts(store) : []));
  for (const name of Object.keys(COMPONENTS) as PortalPage[]) {
    // The component keeps its later steps (a code to verify, a second factor) in paths under
    // its own, so they are served the same page.
    app.get(`/${name}`, page(name));
    app.get(`/${name}/*`, page(name));
  }
}

interface PickableAccount {
  id: string;
  label: string;
}

/** The users the picker offers, read afresh for every page, so a sign-up shows up at once. */
function pickableAccounts(store: Store): PickableAccount[] {
  const cs = getClerkStore(store);
  return cs.users
    .all()
    // Clerk turns a banned or locked user away, so the picker does not offer one.
    .filter((user) => !user.banned && !user.locked)
    .map((user) => {
      const emails = cs.emailAddresses.findBy("user_id", user.clerk_id);
      const email = (emails.find((e) => e.is_primary) ?? emails[0])?.email_address ?? user.username ?? user.clerk_id;
      const orgs = cs.memberships
        .findBy("user_id", user.clerk_id)
        .map((m) => {
          const org = cs.organizations.findOneBy("clerk_id", m.org_id);
          return org ? `${org.name}, ${m.role.replace(/^org:/, "")}` : null;
        })
        .filter((org): org is string => org !== null);
      // The email and organizations alone: a select shows one line of each, and these tell accounts
      // apart where a name may not.
      const label = `${email} · ${orgs.length ? orgs.join("; ") : "no organization"}`;
      return { id: user.clerk_id, label };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

function pickerHtml(accounts: PickableAccount[]): string {
  if (accounts.length === 0) return "";
  const options = accounts
    .map((account) => `<option value="${escapeAttr(account.id)}">${escapeHtml(account.label)}</option>`)
    .join("");
  return `<section id="picker" aria-labelledby="picker-title">
  <p class="tag">Clerk emulator · local development only</p>
  <h2 id="picker-title">Sign in as an account</h2>
  <p>A debugging shortcut of the emulator's. Clerk's real sign-in page has nothing like it, so your app never shows it in production.</p>
  <form id="picker-form">
    <select id="picker-account" aria-label="Account">${options}</select>
    <button type="submit">Sign in</button>
  </form>
  <p id="picker-error" role="alert" hidden></p>
</section>`;
}

function portalHtml(name: PortalPage, publishableKey: string, accounts: PickableAccount[]): string {
  const { title, mount } = COMPONENTS[name];
  // The versions installed with the emulator, so the bundles are served locally. Without them,
  // the latest of each major is proxied from the CDN.
  const clerkJs = findLocalPackage("@clerk/clerk-js")?.version ?? "6";
  const ui = findLocalPackage("@clerk/ui")?.version ?? "1";
  const options = {
    // The path the component routes its steps under.
    path: `/${name}`,
    // The component honours `redirect_url` from the query; this is where it goes without one.
    fallbackRedirectUrl: "/",
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Clerk emulator</title>
<style>
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
    gap:1.5rem;padding:2rem 1rem;box-sizing:border-box;background:#f4f4f5;font-family:system-ui,-apple-system,sans-serif}
  #error{color:#b91c1c;max-width:28rem}
  #picker{box-sizing:border-box;width:25rem;max-width:100%;padding:1rem 1.25rem;border:2px dashed #d97706;
    border-radius:.75rem;background:#fffbeb;color:#451a03;font-size:.875rem}
  #picker .tag{margin:0;font-size:.75rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#b45309}
  #picker h2{margin:.25rem 0 .5rem;font-size:1rem}
  #picker p{margin:0 0 .75rem;line-height:1.4}
  #picker form{display:flex;gap:.5rem}
  #picker select{flex:1;min-width:0;padding:.4rem;border:1px solid #d6d3d1;border-radius:.375rem;background:#fff;font:inherit}
  #picker button{padding:.4rem .9rem;border:0;border-radius:.375rem;background:#b45309;color:#fff;font:inherit;cursor:pointer}
  #picker button:disabled{opacity:.6;cursor:default}
  #picker-error{color:#b91c1c;margin:.75rem 0 0 !important}
</style>
</head>
<body>
<div id="portal"></div>
<p id="error" hidden></p>
${pickerHtml(accounts)}
<script src="/npm/@clerk/clerk-js@${escapeAttr(clerkJs)}/dist/clerk.browser.js"
  data-clerk-publishable-key="${escapeAttr(publishableKey)}"
  data-clerk-proxy-url="${PORTAL_FAPI_PATH}"></script>
<script src="/npm/@clerk/ui@${escapeAttr(ui)}/dist/ui.browser.js"></script>
<script>
const base = ${JSON.stringify(`/${name}`)};
function go(to, method) {
  const url = new URL(to, location.href);
  const ownStep = url.origin === location.origin && (url.pathname === base || url.pathname.startsWith(base + "/"));
  if (ownStep) history[method](null, "", url);
  else location.assign(url);
}
// The account picker, on the sign-in page only: a ticket for the chosen user from the emulator,
// redeemed by clerk-js as a sign-in, then back to where the component would have gone.
function enablePicker() {
  const form = document.getElementById("picker-form");
  if (!form) return;
  const error = document.getElementById("picker-error");
  const button = form.querySelector("button");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    error.hidden = true;
    try {
      const res = await fetch(${JSON.stringify(ACCOUNT_PICKER_TICKET_PATH)}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: document.getElementById("picker-account").value }),
      });
      if (!res.ok) throw new Error("the emulator refused (" + res.status + ")");
      const { ticket } = await res.json();
      const signIn = await window.Clerk.client.signIn.create({ strategy: "ticket", ticket });
      await window.Clerk.setActive({ session: signIn.createdSessionId });
      // As the component does: redirect_url, else its fallback, and only to a web page. Built
      // with auth, so the app's clerk-js finds this client however its cookies are kept.
      const fallback = ${JSON.stringify(options.fallbackRedirectUrl)};
      const target = new URL(new URLSearchParams(location.search).get("redirect_url") || fallback, location.href);
      if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("redirect_url is not a web page");
      location.assign(window.Clerk.buildUrlWithAuth(target.href));
    } catch (err) {
      error.textContent = "Could not sign in: " + (err && err.message ? err.message : err);
      error.hidden = false;
      button.disabled = false;
    }
  });
}
(async () => {
  try {
    await window.Clerk.load({
      ui: { ClerkUI: window.__internal_ClerkUICtor },
      // The component routes its steps by path. Left to itself, clerk-js would load each step as a
      // new page and lose the step in progress, so a step of this page's component changes the
      // history alone, as a framework's router does for an app. Anything else (the other
      // component's page, the app) is loaded.
      routerPush: (to) => go(to, "pushState"),
      routerReplace: (to) => go(to, "replaceState"),
      // Clerk allows redirects only to its own domains by default; the apps this portal sends
      // people back to are on other local origins.
      allowedRedirectOrigins: [/^https?:\\/\\//],
    });
    window.Clerk.${mount}(document.getElementById("portal"), ${JSON.stringify(options)});
    enablePicker();
  } catch (err) {
    const el = document.getElementById("error");
    el.textContent = "Clerk failed to load: " + (err && err.message ? err.message : err);
    el.hidden = false;
  }
})();
</script>
</body>
</html>`;
}
