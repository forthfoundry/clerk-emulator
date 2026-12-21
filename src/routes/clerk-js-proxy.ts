import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import type { RouteContext } from "../framework/index.js";

// Serves the clerk-js browser bundle (and, for clerk-js 6, the `@clerk/ui`
// bundle it loads beside it), so a frontend app can load it from the emulator
// origin (via proxyUrl) instead of Clerk's CDN. Not part of the Clerk API
// surface — purely a dev convenience for browser demos.
//
// clerk-js's loader asks for `/npm/@clerk/<package>@<version>/dist/<file>`,
// where `<version>` is the major (`@6`) unless the app pins `clerkJSVersion`.
// The copies of `@clerk/clerk-js` and `@clerk/ui` installed with the emulator
// answer every version they satisfy, with no network, so the emulator stays
// offline for an app on the default. Any other version (an older pin, another
// major, a dist-tag) is proxied from jsDelivr as before.
//
// Successful CDN responses are cached in memory for the life of the process,
// and the CDN fetch is retried a few times (with a per-attempt timeout), so
// transient CDN blips or rate-limiting don't leave clerk-js failing to load.
const CDN = "https://cdn.jsdelivr.net/npm";

const LOCAL_PACKAGES = new Set(["@clerk/clerk-js", "@clerk/ui"]);
const CONTENT_TYPES: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

interface LocalPackage {
  root: string;
  version: string;
}

// `@clerk/clerk-js` exports no `./package.json`, so resolve its entry and walk
// up to the directory holding its own package.json. Null when the package
// isn't installed (the proxy then answers every version).
export function findLocalPackage(name: string): LocalPackage | null {
  try {
    let dir = dirname(createRequire(import.meta.url).resolve(name));
    for (;;) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest)) {
        const pkg = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; version?: string };
        if (pkg.name === name && pkg.version) return { root: dir, version: pkg.version };
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    return null;
  }
}

// `6`, `6.39` and `6.39.0` are satisfied by 6.39.0; `6.17.0`, `5` and `latest` are not.
function satisfies(requested: string, installed: string): boolean {
  return requested === installed || installed.startsWith(`${requested}.`);
}

async function fetchWithRetry(url: string, attempts = 3): Promise<Response | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (res.ok) return res;
    } catch {
      // network error / timeout — fall through to retry
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 250 * (i + 1)));
  }
  return null;
}

export function clerkJsProxyRoutes({ app }: RouteContext): void {
  const cache = new Map<string, { body: string; contentType: string }>();
  const local = new Map<string, LocalPackage | null>();
  const localPackage = (name: string) => {
    if (!local.has(name)) local.set(name, findLocalPackage(name));
    return local.get(name)!;
  };

  app.get("/npm/:path{.+}", async (c) => {
    const path = c.req.param("path");
    const cors = { "Access-Control-Allow-Origin": "*" };

    const match = /^(@clerk\/[^/@]+)@([^/]+)\/(.+)$/.exec(path);
    const pkg = match && LOCAL_PACKAGES.has(match[1]) ? localPackage(match[1]) : null;
    if (match && pkg && satisfies(match[2], pkg.version)) {
      const file = resolve(pkg.root, match[3]);
      // The path comes from the request: never read outside the package.
      if (!file.startsWith(pkg.root + sep)) return c.text("Not found", 404);
      try {
        const body = await readFile(file);
        return c.body(body, 200, {
          "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
          "Cache-Control": "public, max-age=3600",
          ...cors,
        });
      } catch {
        return c.text("Not found", 404);
      }
    }

    const cached = cache.get(path);
    if (cached) return c.body(cached.body, 200, { "Content-Type": cached.contentType, ...cors });

    const res = await fetchWithRetry(`${CDN}/${path}`);
    if (!res) return c.text("Failed to load clerk-js", 502);

    const body = await res.text();
    const contentType = res.headers.get("content-type") ?? "application/javascript";
    cache.set(path, { body, contentType });
    return c.body(body, 200, { "Content-Type": contentType, ...cors });
  });
}
