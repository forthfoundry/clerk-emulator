---
"clerk-emulator": minor
---

clerk-js's `organization.update({ name, slug })` works: the Frontend API answers `PATCH /v1/organizations/:orgId` (or `POST` with `_method=PATCH`) for a member holding `org:sys_profile:manage`, on the browser's own session, refuses a slug another organization holds, and sends `organization.updated`. The Backend API's update is unchanged for requests with a secret key.
