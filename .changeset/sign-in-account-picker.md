---
"clerk-emulator": minor
---

The sign-in page has an account picker, a debugging shortcut marked as the emulator's own: choose any of the emulator's accounts and be signed in as it with no password or code. It sits beside clerk-js's `<SignIn>`, which works as before.

A user without a password is offered the email code alone, as Clerk does, rather than a password step they could not pass. A first-factor attempt with a strategy the emulator does not check is now refused, where it used to verify the first factor outright.
