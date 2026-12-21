---
"clerk-emulator": patch
---

`attempt_second_factor` answers 422 unless the sign-in is waiting for a second factor, so a sign-in can no longer skip its first factor, or mint another session after completing, with the fixed TOTP code.
