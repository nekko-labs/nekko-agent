# Security policy

Thank you for helping keep Nekko Agent and its users safe. If you think you have
found a security problem, please tell us privately first, so we can fix it before
it becomes public.

## How to report a vulnerability

**Report it privately on GitHub:** open the repository's
[Security tab](https://github.com/nekko-labs/nekko-agent/security) and choose
**Report a vulnerability**. Only you and the maintainers can see the report, and
we can work on the fix together in a private copy of the repository.

You can also reach us on our Discord server, **in a direct message to a member of
the team only**. Use Discord to make first contact or to ask where to send
something, and leave the details out of every public channel.

Please do not report security problems in public issues, pull requests,
discussions or public Discord channels.

A useful report says:

- what is affected (the app, the engine, the CLI, a phone app, a Nekko Cloud
  service) and which version;
- what someone could do with the problem, and what they need first (an account,
  a paired phone, a file the agent reads);
- the steps to reproduce it, and a proof of concept if you have one.

## What happens next

- We confirm that we received your report within **3 working days**.
- We tell you whether we can reproduce it and how we plan to fix it, and keep you
  updated until it is fixed.
- We aim to release a fix within **90 days**, sooner for serious problems.
- When the fix is out, we publish a GitHub security advisory. We credit you in
  it, unless you would rather stay anonymous.

Please give us the time to release a fix before you share details publicly. We
do not offer paid rewards at the moment.

## Supported versions

We fix security problems in the **latest release** and in the current nightly
builds. Please check that the problem still happens on the latest version before
reporting it.

## Scope

In scope: everything in this repository, including the desktop app, the `nekkod`
engine, the CLI and MCP server, the Local Web UI and the Docker image, the iPhone
and Android apps, and the Nekko Cloud services built from it (the API, the relay
and the artifact server).

This includes ways to make the agent act against its user: for example, content
the agent reads (a web page, a file, a tool's output) that gets private data sent
out, or an action run, without the approval Nekko Agent should ask for.

Out of scope:

- problems in third-party software and services we use (model providers,
  `llama.cpp`, operating systems): please report those to their maintainers, and
  tell us too if Nekko Agent makes them worse;
- denial of service by sheer volume of traffic;
- attacks that need full control of the user's computer or unlocked phone first;
- social engineering of the team or of users;
- a model saying something wrong or harmful, when no data leaves and no action
  runs without the approval Nekko Agent should ask for.

## Testing safely

Test only against your own installation and your own accounts. Do not access,
change or delete other people's data, and do not run automated scans against
Nekko Cloud services: if you need a test environment, ask us.
