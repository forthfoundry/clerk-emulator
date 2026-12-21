---
"clerk-emulator": minor
---

Serve clerk-js offline: `@clerk/clerk-js` 6.39.0 and `@clerk/ui` 1.40.0 are now dependencies, and `/npm/@clerk/{clerk-js,ui}@<version>/…` answers from them for any version they satisfy (clerk-js 6's default `@6` included). Any other version is still proxied from jsDelivr.
