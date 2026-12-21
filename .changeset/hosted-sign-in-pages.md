---
"clerk-emulator": minor
---

Serve `/sign-in` and `/sign-up` pages in place of Clerk's hosted Account Portal: clerk-js's `<SignIn>` and `<SignUp>`, from the bundles the emulator carries, sending the visitor back to `redirect_url` signed in. The environment now names them as the instance's sign-in and sign-up URLs (`http://localhost:4000/sign-in` by default) rather than the app's relative `/sign-in` and `/sign-up`, so an app with no sign-in pages of its own works as it does against Clerk. Set `CLERK_SIGN_IN_URL` and `CLERK_SIGN_UP_URL` to keep sending visitors to the app's own pages. The Frontend API is also answered under `/__clerk`, for the pages' clerk-js.
