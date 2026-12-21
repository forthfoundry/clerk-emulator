---
"clerk-emulator": minor
---

Answer clerk-js's `organization.getMemberships()`: the Frontend API's `GET /v1/organizations/:orgId/memberships` lists an organization's memberships, with each member's public user data, to a member on a session of the requesting browser's own client, filtered by `role[]` (or `role`) and paged by `limit` and `offset`.
