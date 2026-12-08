---
status: accepted
date: 2026-12-07
---

# 0150. The iPhone navigates from a glass side panel

## Context

The iPhone's chat list reached everything else through a dropdown on its leading button: search, settings, computers, a handful of destinations and an account submenu. It could not hold the desktop's destinations (Library, Git, Connectors, Models) or recent chats without growing into a long menu, and it had no gesture. #4250 drafted a grouped drawer (Work, Computers, Tools) as a plain sheet. Philip asked (2026-12-07) for a seamless, faded-glass side panel with fluid motion that matches the desktop, with Bots to replace Automations later.

## Decision

On iPhone the leading button and a swipe from the left edge of the chat list open a full-height side panel (`SidePanelHost` in `apps/ios/App/Views/SidePanel.swift`). Its glass is one even tint of the theme's paper over the blurred screen. The big rows are the places used most (Agents, Library, Code, More); Code holds Git, Automations and Logs, and More holds the rest. Recent agents and the account with Settings follow. Show chats from is a filter, so it lives in the Agents page's filter menu. It follows the finger and settles with a critically damped spring, and Reduce Motion keeps only the fades. The older menu's accessibility identifiers stay on the same destinations, so existing UI tests and automation still find them.

#4250's grouped drawer is not taken on iPhone. Its Android half is the starting point for the Android panel (#4274).

## Consequences

- New destinations go into the panel: a big row when people go there often, otherwise More. Bots, named Kitts, come first: a big row, and their list before Chats (design v2).
- Connectors moves from the account submenu to More; the account keeps Profile, Customization and Usage and limits.
- The edge swipe is only on the chat list, so it never fights Back on a pushed screen.
- Android follows with a Material navigation drawer of the same rows and order (#4274).
