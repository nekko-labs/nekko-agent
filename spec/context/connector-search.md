---
title: "Search connectors by service or action"
area: context
---

# Search connectors by service or action

[Implemented for CLI and MCP, not released] People can search the same reviewed directory in Nekko Agent and Hypergate, including by example action. `nekko-agent connectors search` reads no profile and works offline. `nekko-agent_connectors_search` also accepts `live: true` to include names of active MCP tools from the target, including custom servers. Search never starts a connector, installs code or grants access. Results distinguish native accounts, gateway routes, registry names and directory-only suggestions. Example actions are not authorizations.

Private servers remain in the existing settings flow. A separate public proposal form accepts public documentation for maintainer review, never prefilled from a person's settings. The reviewed Hypergate module is copied offline and checked with `node scripts/sync-connector-directory.mjs <checkout> --check`. Future work: automated drift checks, visual catalog integration and verification of each provider's capabilities after consent. No live PostHog session was used to verify the registry example.
