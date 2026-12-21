import type { Context } from "hono";
import type { AppEnv, RouteContext } from "../framework/index.js";
import { escapeAttr } from "../framework/ui.js";
import { findLocalPackage } from "./clerk-js-proxy.js";
import { getEmulatorConfig } from "./fapi-client.js";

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

  const page = (name: PortalPage) => (c: Context<AppEnv>) => c.html(portalHtml(name, getEmulatorConfig(store).publishableKey));
  for (const name of Object.keys(COMPONENTS) as PortalPage[]) {
    // The component keeps its later steps (a code to verify, a second factor) in paths under
    // its own, so they are served the same page.
    app.get(`/${name}`, page(name));
    app.get(`/${name}/*`, page(name));
  }
}

function portalHtml(name: PortalPage, publishableKey: string): string {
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
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    background:#f4f4f5;font-family:system-ui,-apple-system,sans-serif}
  #error{color:#b91c1c;max-width:28rem}
</style>
</head>
<body>
<div id="portal"></div>
<p id="error" hidden></p>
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
