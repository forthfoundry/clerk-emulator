---
"clerk-emulator": patch
---

Only requests made with a key are rate limited. Anonymous requests, which include every browser's Frontend API calls, no longer share one budget of 5000 an hour that a parallel browser test suite exhausts.
