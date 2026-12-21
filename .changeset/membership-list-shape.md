---
"clerk-emulator": patch
---

`GET /v1/organizations/:orgId/memberships` answers Clerk's paginated `{ data, total_count }` instead of a bare array, so `getOrganizationMembershipList()`'s `data` and `totalCount` are filled in.
