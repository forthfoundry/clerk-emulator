---
"clerk-emulator": patch
---

FAPI answers the lists clerk-js's organization switcher loads (`/v1/me/organization_invitations`, `/v1/me/organization_suggestions`, `/v1/organizations/:orgId/membership_requests`) with an empty list instead of a 404.
