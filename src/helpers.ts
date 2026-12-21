import { randomUUID } from "node:crypto";
import type { ClerkUser, ClerkEmailAddress, ClerkOrganization } from "./entities.js";

export function generateClerkId(prefix: string): string {
  const compact = randomUUID().replace(/-/g, "");
  return `${prefix}${compact.slice(0, 24)}`;
}

export function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

// Custom permissions the admin role holds, from CLERK_EMULATOR_ADMIN_PERMISSIONS
// (comma-separated `org:<feature>:<permission>`), as a Clerk dashboard grants
// custom permissions to a role. `org:sys_*` and malformed entries are ignored.
// Read on every call, so memberships written after a restart with a new value
// carry it.
function adminCustomPermissions(): string[] {
  return (process.env.CLERK_EMULATOR_ADMIN_PERMISSIONS ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^org:[^:]+:[^:]+$/.test(p) && !p.startsWith("org:sys_"));
}

// Canonical default permissions for an organization role: the system ones, and
// for the admin the custom ones configured above. Used by org creation,
// membership create/update, and seeding so the lists never drift.
export function defaultOrganizationPermissions(role: string): string[] {
  if (role === "org:admin") {
    return [
      "org:sys_profile:manage",
      "org:sys_profile:delete",
      "org:sys_memberships:read",
      "org:sys_memberships:manage",
      "org:sys_domains:read",
      "org:sys_domains:manage",
      ...adminCustomPermissions(),
    ];
  }
  return ["org:sys_memberships:read"];
}

// A v2 session token's org permissions, encoded as Clerk encodes them and as
// @clerk/shared's jwtPayloadParser (behind @clerk/backend's `auth().has()`)
// reads them:
// - `fea` lists each org feature as `o:<feature>`;
// - `o.per` lists the distinct permission names;
// - `o.fpm` holds one decimal bitmask per feature, in `fea` order, with bit i
//   (least significant first) set when that feature holds `per[i]`.
// System permissions (`org:sys_*`) are left out, as Clerk leaves them out of
// session tokens. Empty strings mean there is nothing to encode.
export function encodeV2OrgPermissions(permissions: string[]): { fea: string; per: string; fpm: string } {
  const features: string[] = [];
  const names: string[] = [];
  const granted = new Map<string, Set<string>>();
  for (const permission of permissions) {
    const [scope, feature, name] = permission.split(":");
    if (scope !== "org" || !feature || !name || feature.startsWith("sys_")) continue;
    if (!granted.has(feature)) {
      granted.set(feature, new Set());
      features.push(feature);
    }
    granted.get(feature)!.add(name);
    if (!names.includes(name)) names.push(name);
  }
  const fpm = features.map((feature) =>
    names.reduce((mask, name, i) => (granted.get(feature)!.has(name) ? mask | (1n << BigInt(i)) : mask), 0n).toString(),
  );
  return { fea: features.map((f) => `o:${f}`).join(","), per: names.join(","), fpm: fpm.join(",") };
}

export function createDefaultUser(): Omit<ClerkUser, "id" | "created_at" | "updated_at"> {
  const now = nowUnix();
  return {
    clerk_id: generateClerkId("user_"),
    username: null,
    first_name: "Test",
    last_name: "User",
    image_url: null,
    profile_image_url: null,
    external_id: null,
    primary_email_address_id: null,
    primary_phone_number_id: null,
    password_enabled: true,
    password_hash: "test_password",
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
  };
}

export function createDefaultEmailAddress(
  userId: string,
  email: string,
  primary: boolean,
): Omit<ClerkEmailAddress, "id" | "created_at" | "updated_at"> {
  const now = nowUnix();
  return {
    email_id: generateClerkId("idn_"),
    email_address: email,
    user_id: userId,
    verification_status: "verified",
    verification_strategy: "email_code",
    is_primary: primary,
    reserved: false,
    created_at_unix: now,
    updated_at_unix: now,
  };
}

export function createDefaultOrganization(): Omit<ClerkOrganization, "id" | "created_at" | "updated_at"> {
  const now = nowUnix();
  return {
    clerk_id: generateClerkId("org_"),
    name: "My Company",
    slug: "my-company",
    image_url: null,
    has_logo: false,
    members_count: 0,
    pending_invitations_count: 0,
    public_metadata: {},
    private_metadata: {},
    max_allowed_memberships: null,
    admin_delete_enabled: true,
    created_at_unix: now,
    updated_at_unix: now,
  };
}

export function userDisplayName(user: Pick<ClerkUser, "first_name" | "last_name" | "username">): string {
  const combined = [user.first_name, user.last_name].filter(Boolean).join(" ");
  return combined || user.username || "User";
}
