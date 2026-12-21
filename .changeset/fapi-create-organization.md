---
"clerk-emulator": minor
---

Answer clerk-js's `createOrganization()`: the Frontend API's `POST /v1/organizations` creates an organization on a session of the requesting browser's own client, with its creator as admin, and sends `organization.created` and `org_membership.created`.
