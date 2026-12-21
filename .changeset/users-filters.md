---
"clerk-emulator": patch
---

`GET /v1/users` honours the `user_id` and `organization_id` filters (`getUserList({ userId, organizationId })`), instead of ignoring them and answering the newest users.
