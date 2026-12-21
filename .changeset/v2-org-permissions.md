---
"clerk-emulator": patch
---

v2 session tokens encode organization permissions as Clerk does (`fea`, with `o.per` and `o.fpm` bitmasks), so `@clerk/backend`'s `auth().has({ permission })` and `orgPermissions` see them. System permissions are left out of the token, as Clerk leaves them out.
