---
status: accepted
date: 2026-12-09
---

# 0171. The Agents panel has no manual order

## Context

The Agents panel's default sort was **Manual** (#3974): cards could be dragged into order in every
grouping, and a card ever dragged ranked above every card never dragged. Chat groups also got an
order of their own, set by dragging a group's heading, that applied whatever the sort (#4032), with
chats in no group always below every group. In use, many chats did not sit where they finished:
an old dragged chat or an old group held a chat that had just finished far down the list. Philip
asked (2026-12-09) to remove the manual sorting option, and for groups, and moving them, never to
change the order (#4556).

## Decision

- **Sort by** offers Last updated (the default, newest first), Date created and Name. A view saved
  on Manual opens as Last updated, newest first.
- Last updated is the time the card shows (`activityAt`): a chat's last reply while it is idle or
  done, so the chat that finished last is on top. Filing it under a group or tag does not move it.
- Cards are not dragged into order in any grouping, and chat groups have no order of their own: a
  group's box sits where its best-sorted chat sorts, and chats with no group stay where they sort,
  between the boxes. This also applies inside each Profile group; profiles
  themselves keep their settings order, with terminals grouped separately.
- Dragging still files: a chat onto a group's box or an empty group, out of every box, onto another
  project (grouped by project), and onto the board. Projects can still be dragged into order when
  grouped by project.
- The saved orders (`order` on chats and terminals, `nekko.agentPanelOrder`,
  `nekko.chatGroupOrder`) are left where they are and no longer read.
- The phone chat lists follow (2026-12-11, #4557): Sort by is Last updated (newest first) or Name,
  a phone view saved on Manual opens as Last updated, and project groups list their chats newest
  first. The phones' Reorder groups still orders project folders.

This reverses #3974's manual sort and #4032's group order.

## Alternatives closed off

- **Keep Manual, but not as the default.** The order would still drift from when chats finished
  for anyone who picked it, and the panel's main job is showing what just finished.
- **Dragged chats sorted among the rest by time.** A drag that does not hold its place is not an
  order, and it would still need the drop preview and saved order kept working.
- **Groups in their own order, chats by time inside.** That is the old behavior that hid newer
  chats below older groups.
