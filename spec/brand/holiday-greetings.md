---
title: "Nekko's holiday greetings"
area: brand
---

# Nekko's holiday greetings

**User intent (Philip, 2027-01-01):** on holidays, Nekko has a special welcome message for each one.

**Status:** `[implemented 2027-01-01 on desktop, iPhone and Android; date rules unit-tested on all three; see the PR for what was checked on screen]`

On a holiday, a new chat greets you with that day's line instead of an ordinary question, in every language the app has.

| Holiday | When | Greeting |
| --- | --- | --- |
| New Year | January 1; in Japan January 1 to 3 | Happy New Year! What’s first? |
| Lunar New Year | its first day | Happy Lunar New Year! |
| Valentine's Day | February 14 | Happy Valentine’s Day! |
| Cat Day | August 8; in Japan also February 22 | It’s Cat Day! My favorite. |
| Eid al-Fitr | its first day | Eid Mubarak! |
| Easter | Western Easter Sunday | Happy Easter! What shall we hatch? |
| Diwali | the main day | Happy Diwali! Let’s light up an idea. |
| Halloween | October 31 | Happy Halloween! Trick or task? |
| Thanksgiving | US: fourth Thursday of November. Canada: second Monday of October. Nowhere else | Happy Thanksgiving! Glad you’re here. |
| Hanukkah | its first full day | Happy Hanukkah! |
| Christmas | December 24 and 25 | Merry Christmas! |
| New Year's Eve | December 31 | Last day of the year! One more idea? |

- **Desktop and Local Web UI:** every chat made that day gets the line and keeps it, like any greeting. The very first chat's own greeting and Photo chats are unchanged.
- **Phones:** the line takes the first question's place, so New chat opens on it, then the questions turn every 8 seconds as usual and it comes round again. It carries no name.
- **One holiday a day.** When two share a date, New Year wins, then the days that follow another calendar, then the rest. Hanukkah moves to its second day when the first is Christmas.
- **Dates:** the device's own date and region. Lunar New Year, Eid, Diwali and Hanukkah come from a table of published dates, because the system calendars are a day off for some. It covers 2027 to 2033 and needs new years added then; Eid and Diwali can fall a day either side locally.
- **Privacy:** worked out on the device. Nothing is fetched, stored or sent, and it does not read your calendar or guess what you celebrate.
- It works with every theme. The Winter and Spooky themes' dressing ([Winter](winter-theme.md)) is separate.

The rules live in `apps/desktop/src/renderer/holidays.ts`, `Holiday.swift` and `Holiday.kt`; `holidays.test.ts` fails if the dates, words or translations differ.
