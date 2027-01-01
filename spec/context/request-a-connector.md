---
title: "Request a connector"
area: context
---

# Request a connector

`[implemented 2026-12-19: desktop and Local Web UI; renderer-tested and checked in a hidden renderer; not yet seen arriving at Nekko Cloud]`

**User intent (Philip):** "on the connectors page, add in a request a connector. it should have a simple form or give them the prompt to run with an agent (the recommended approach. it should help fill out their detail)."

## The group

The last group of Plugins › Connectors, **Don't see yours?** (`components/ConnectorRequest.tsx`): one line on what it is for, then **Ask an agent to help** (primary, marked Recommended), **Fill in a form** and **Copy the prompt**.

- **Ask an agent to help** opens a new chat with the prompt in its message box (`connectorRequestPrompt`); nothing is sent until Send. The agent asks which service, what to read, whether to write and which plan, one or two questions at a time; looks up the official API (or how other apps reach a local app such as Apple Notes), sign-in, the calls needed and limits; and ends with a request in the form's shape (Service, What it should do, Sign-in, API docs, Notes) to paste into the form. It is told not to send anything itself. With no model set up, a toast points to the form.
- **Fill in a form** opens inline: Service or app (required), What should it do? (Read my tasks or to-dos, Read my notes or documents, Create or update things, Search it from a chat), Details (optional, where the agent's request goes), and the contact switch from Send feedback ("Include my name and email so we can tell you when it is ready", on, when Settings has them). **Send request** sends a quick note through `feedback:send` ("Needs improvement: Connector request: <service>", the ticked needs and the details), so it lands in the feedback admin with the rest. Then: "Thanks! Your request for <service> is on its way. We read every one."
- **Copy the prompt** copies the same prompt, for an agent elsewhere.

Usage reports, when on, get `feature_used` with `connector_request` and `opened`, `agent_started`, `prompt_copied` or `sent`, never the service named.
