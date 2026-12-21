---
"clerk-emulator": minor
---

`setActive({ organization })` changes the session's active organization: the session keeps it, its tokens (FAPI, Backend API and the handshake's) carry it, and the client's `__client_uat` moves on. `getToken({ organizationId })` mints a token for another organization without switching to it. A session that never chose one still carries the user's first membership.
