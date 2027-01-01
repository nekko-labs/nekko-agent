# Usage and crash reports

Nekko Agent can send reports of which features get used and what goes wrong, to help fix bugs, help you with problems and decide what to build. They never include your chats, prompts, files or model replies. **The app's setup turns it on by default; one switch turns it off.** On the command line it is off unless you turn it on.

## Turning it on or off

- During setup, the last page, **Make it yours**, has **Help out the Nekko team**, on by default. Switch it off there and reports stay off.
- If you sign in during setup and your earlier answers come back, that page is skipped and reports stay off on that computer until you turn them on.
- On the command line, `nekko-agent setup` asks once, and pressing Enter means no. Change it any time with `nekko-agent reports on` or `nekko-agent reports off`.
- Any time: **Settings > General > Help improve Nekko Agent** (the first card).

Each time you turn it on, Nekko Agent makes a new random id, so reports from before and after are not linked.

## Your support code

While reports are on, the same card (or `nekko-agent reports`) shows your **support code**, such as `7F3A9-0C21B`: the first ten digits of your random id, which every report carries as `anonymous_id`. **Send feedback** includes it with the app info, and you can copy it into an email, so we can find the error reports behind your note. It changes each time you turn reports off and on.

If Nekko Agent's engine stops unexpectedly and restarts, the app offers **Send report**, which opens Send feedback with the crash filled in. This works whether or not reports are on.

The iPhone and Android apps send no usage or crash reports on their own. If one of them crashes, it offers **Send report** the next time you open it, with the kind of crash and where in the code it happened filled in, never the error's message or your chats. You can read and change it, and nothing is sent until you press Send.

## Linking reports to your account (optional)

A second switch on the same card, **Link reports to my Nekko Cloud account**, is off by default. Turned on while you are signed in to Nekko Cloud, each report also carries your account id as `account_id` (never your email), so we can find your error reports and contact you about a problem. Turn it off, sign out, or turn reports off, and reports stop carrying it; turning reports off also turns this switch off.

## What we promise

- On by default in setup. One switch turns it off, any time, in Settings.
- Includes a random id, your approximate location (city and country, looked up from your IP address, which is not kept), your time zone and when you use the app, your app version, OS and hardware, which features, models, modes and settings you use, and how fast local models run on your computer.
- Never your chats, prompts, files, folder names or model replies.
- Error reports are scrubbed of secrets, personal details and file paths.
- Not tied to your name or email unless you link your Nekko Cloud account in Settings, so we can contact you about a problem.
- Never sold or shared. Used only to fix bugs, help you with problems and decide what to build.

## What a report contains

Every report carries the app version, edition, OS and CPU type, and whether the app is an installed release or was built from source. Its UTC timestamp is recorded when the event happens, not when the batch is later sent; it also carries the local hour and weekday for that same instant, and your time zone (such as `Asia/Tokyo`). PostHog looks up the approximate location (city and country) from the IP address the report arrives from, and our PostHog project discards the IP address itself before storing anything.

If you turned reports on before 4 December 2026, you agreed to reports without location. Yours stay that way until you choose **Accept the updated reports** in Settings, or turn reports off.

- **App started:** your hardware: CPU model and cores, RAM, GPU name and video memory (in whole gigabytes), whether memory is shared, and which compute backends work.
- **App opened and closed:** and how long it ran, in seconds. On the command line, each command that starts its own engine counts as one start and one close.
- **A chat turn started:** the concrete provider and model route admitted for that turn, whether it ran locally, offline, in a sandbox or a worktree, the permission mode (Ask, Guardrails, YOLO or Plan), whether a person, automation or a subagent started it, how many other chats were running, which connector kinds are connected (such as `github`) and how many MCP servers you have. In a Fusion chat, its Fusion strategy (such as Balanced or Local first), and the orchestration strategy (Solo, Balanced or Swarm). For non-incognito turns it includes an opaque chat pseudonym so distinct chats can be counted within this opt-in install identity. The pseudonym changes when the install id changes and cannot link the same synced chat across installs. The raw chat id is never sent. A local file name or path is never sent. A local model from Nekko's model list is named by its list id (such as `qwen3.6-35b-a3b`); any other local model is described by its architecture, size and quantization (such as `unlisted qwen35 9B Q4_K_M`). When Claude Code picks the model itself, the report names the model Claude Code is set to use, if you set one. Not the prompt, reply, chat title, folders, files or connector accounts.
- **Local model speeds, once a day:** for each local model build and the way it ran (the engine, such as llama.cpp or flyx, the speculative drafter, the context size, sessions at once, the KV cache type and how many layers were on the graphics card), only when it has new replies since the last report: how many replies, how fast it wrote and read (median and spread, in tokens per second), how deep into conversations they were, how many drafted tokens the model kept, and the speed Nekko estimated for it. With it, the GPU's model class, video memory, engine build, memory bandwidth and CPU cores. A model from Nekko's model list is named (such as `qwen3.6-35b-a3b`); any other model is described only by its architecture, quantization, size and parameter count, never its name or file. At most 20 a day.
- **Voice dictation used:** which speech engine.
- **A CI runner job ended:** how it ended and how long it took. Not the repository or workflow.
- **A screen opened:** its name, such as `models` or `settings`.
- **A control clicked:** the screen and the control's fixed name, such as `Add provider`. A control whose name includes something of yours (a file, chat or person's name) is never reported.
- **A prompt sent in the desktop or web chat:** whether you used a suggestion, wrote your own text or combined the two. We count first messages, follow-ups and question cards separately. Your device estimates how many characters you supplied and reports only a range (0, 1 to 20, 21 to 100, 101 to 500, or over 500). Never the text, the options you chose or your keystrokes. Incognito chats skip this report.
- **A feature used:** which one and what was done, in fixed words, such as Next up's brief opened, a to-do added, a note edited, a What I did summary set up for the week, copied or saved, or a question answered from Next up. Never the to-do, the note, the summary or anything else you wrote.
- **"Like this feature?" answered:** the feature and where it was (such as Next up), thumb up or down, which of the offered reasons you ticked (such as "Easy to use"), and whether you wrote a note. Never the note: that goes only to the Nekko team, and only if you press Send.
- **A connector used:** its kind (such as `linear`), whether it was connected, disconnected or read, or a ticket in it was marked done or commented on from Next up, and whether that worked. Never the account, its address, or anything read from it.
- **A plugin installed from Nekko's catalog:** which plugin, sent to Nekko Cloud instead of PostHog, to add one to the number of installs everyone sees. It carries a new random id made for that one install, so a retry isn't counted twice; Nekko Cloud deletes the id after 7 days. Not your random id, your account, your computer or your location, and Nekko Cloud keeps no IP address. Plugins from a file, a folder or a Git address are never sent.
- **Send feedback opened:** which way you opened it: the left rail, the command palette, About, the Help menu, the tray menu, a `nekko-agent://feedback` link, or the offer after an engine crash. Never what you write, or your name or email.
- **An error:** where it happened, the kind of error and the first line of its message (at most 200 characters), and the names of the functions and files it passed through. Never the rest of the message, which could repeat something you typed. Secrets, emails, phone and card numbers, IP addresses, your user name and folder paths are removed first.

## Seeing what is sent

Every send shows in **Settings > Safety > Connections > Usage and crash reports**, with its time and size; plugin installs show under **Plugins** there. **All connections off** stops reports along with everything else.
