---
"clerk-emulator": minor
---

Sign-in tokens: Backend API `POST /v1/sign_in_tokens` (`signInTokens.createSignInToken`) mints a one-time ticket for a user, and a FAPI sign-in with `strategy=ticket` redeems it and signs that user in on the redeeming browser.
