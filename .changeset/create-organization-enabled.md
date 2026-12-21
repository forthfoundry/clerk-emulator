---
"clerk-emulator": patch
---

Users carry `create_organization_enabled: true` and `create_organizations_limit: null`, as on an instance with organization creation enabled, so clerk-js's `<OrganizationList>` shows its "Create organization" action.
