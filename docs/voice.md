# Voice

Talk to Nekko Agent instead of typing. Tap the microphone in a chat's message box once and it stays on: what you say is typed into the chat, and anything that starts with "Nekko" is a command.

Speech is turned into text on your own computer. Nekko Agent never stores, hears, or trains on your voice, and your chats stay yours.

## Turn it on

1. Tap the microphone in any chat's message box.
2. The first time, a short video shows how it works. **Turn on** starts listening; **Not now** closes it without listening. Either way it won't show again; watch it any time from **Settings > Dictation > Watch how voice works**.
3. If no speech engine is set up yet, the microphone asks you to pick one (see [Dictation models](local-models.md#dictation-models)): **Apple speech** on macOS 26 and later, or **Whisper** (Nekko Voice) on Windows and Linux.

While it listens, the microphone is red and a strip above it shows the sound level and the last thing it heard.

## How listening works

- **One microphone for the whole app.** It keeps listening when you switch chats or click into another window.
- **Your words go to the chat you're looking at.** If no chat is focused, they go to the chat where you turned listening on. On a page with no chat (Settings, Models), it keeps listening: what you say is added to that chat's draft ("Added to Billing draft"), and commands like "Nekko, open settings" still work. Nothing is sent until you send it.
- **It works in pieces.** Each pause ends a piece (how long a pause counts is **End utterance after silence** in Settings > Dictation), and a piece never runs past 30 seconds. Pieces are turned into text one at a time and typed in the order you said them. Noise the engine marks as non-speech ("[BLANK_AUDIO]", "(keyboard clicking)") is never typed. If speech can't be turned into text, you'll see it once.
- **Send while dictating** stops listening and waits for the last words. If any piece failed or you left the chat while it was transcribing or handling a voice command, nothing is sent; the words that made it through stay in the draft. A voice command in those last words doesn't run once you have left the chat. On Android, words the phone's own recognizer heard but couldn't make out also hold the message back. The same goes if your iPhone locks while it waits. If you leave New Chat on iPhone while Start is waiting, the words stay in the New Chat draft instead of starting a chat. On the computer, if Nekko just asked what phrase to use for a new command, your answer isn't added to the message. If a new photo is still loading on your iPhone, wait for it to appear, then press Send again.
- **It stops** when you tap the microphone again (what you just said is still typed), when the computer locks or goes to sleep, or when you turn voice off in settings. It never turns itself back on.

## Commands

Start with "Nekko" at the beginning of a sentence: "Fix the login bug. Nekko, send it" types the first sentence and then sends it. A pause after "Nekko" is fine ("Nekko. Send it."), as long as the command follows within 5 seconds. "Nekko" in the middle of a sentence ("tell Nekko to check it") is just text, and a "Nekko, ..." that isn't a command is typed as you said it.

| Say | What happens |
|---|---|
| "Nekko, erase that" (or scratch / cancel / undo that) | Removes the last thing you dictated. |
| "Nekko, delete the last word" (or "backspace", "the last three words", "the last sentence") | Removes that many words or sentences from the end of the message, typed or dictated. |
| "Nekko, change Tuesday to Friday" (or "replace ... with ...") | Changes that phrase in the message, the last place it appears. |
| "Nekko, delete the word really" | Removes that word or phrase. |
| "Nekko, clear it" | Empties the message box. |
| "Nekko, put it back" | Undoes the last erase, delete, change or clear, as long as nothing was added since. |
| "Nekko, send it" | Sends the message. |
| "Nekko, new chat" | Starts a new chat. |
| "Nekko, how's it going" | Shows what the chat is doing: working, waiting for you, or watching a PR. |
| "Nekko, open the one about billing" | Opens the chat that matches. If several match, pick one by tapping it or saying "Nekko, the first one". If none match, the words are typed. |
| "Nekko, ship it" | See below. |
| "Nekko, archive this chat" | Archives the chat, after you confirm. "Complete this session" works too. |
| "Nekko, open settings", "Nekko, switch to desktop 2" | Opens a page, or switches desktops or screens. |
| "Nekko, add a new command for this" | Saves the message as a command of your own (see [Your own commands](#your-own-commands)). On the computer and the iPhone. |
| "Nekko, translate Japanese to English" | Translates between two languages until you say "Nekko, stop translating" (see [Translate a conversation](#translate-a-conversation)). On the computer and the iPhone. |

Each command shows a short message ("Erased", "Sent", "New chat") so you know it ran. If a message can't be sent (no model picked, for example), the reason shows and your words stay in the message box. Commands about a chat (erase, clear, send, ship, how's it going, complete) work on the chat you're looking at; with none open you'll see "Open a chat first".

**"Ship it"** depends on the chat:

- It has an open pull request: Nekko asks to merge it, naming the PR ("Merge owner/repo#123?"), and merges when you confirm. On the computer a stacked PR opens on GitHub instead; on iPhone draft PRs are left alone and nothing opens on GitHub.
- No PR, and the agent is done: sends "Go ahead and build it." If it's waiting on a question, that's the answer.
- An open PR **and** a question waiting: you choose **Merge owner/repo#123** (the PR's name) or **Go ahead**.
- Still working: "It's still working".

**Confirming.** Only merging, archiving a chat and saving a command ask first. Say "Nekko, yes" or tap **Confirm**; "Nekko, no" or **Cancel** to back out. A question waits one minute, then goes away, so a "yes" much later does nothing.

To use the microphone for dictation only, turn off **Enable "Nekko..." commands** in Settings > Dictation. This switch is on the computer only: the phones always listen for "Nekko" commands. On Android they run from the message box's **+ → Dictate** microphone, which types your words at each pause; **Hold to talk** does the same for one held phrase.

## Your own commands

Write or dictate a message you send often, then say "Nekko, add a new command for this". Nekko asks what you want to say for it: answer "standup", say "Nekko, yes", and from then on "Nekko, standup" sends that message. With an empty message box, "this" is the last message you sent. You can also say it all at once: "Nekko, add a command called standup that says summarize what changed since yesterday".

See, add and remove them in **Settings > Dictation > Your commands**. Words that already do something, like "send it", can't be used, and saving the same words again replaces the old command. On the iPhone they are in **Settings > Dictation > Voice commands**, and both show the same list while the computer is connected.

## Translate a conversation

Say "Nekko, translate Japanese to English" in a chat. From then on you can speak either language: Japanese comes back in English, and English comes back in Japanese, for as many turns as you like. "Nekko, translate to Japanese" uses your own language as the other one. The box under the message shows **English ⇄ Japanese · Stop**; click it, or say "Nekko, stop translating", to go back to a normal chat.

It knows English, Spanish, French, German, Italian, Portuguese, Dutch, Polish, Russian, Turkish, Arabic, Hindi, Chinese, Japanese and Korean. The first time you use a language with Apple speech, macOS downloads it. With Whisper you need a multilingual model. Your speech is turned into text on your computer; the text goes to the chat's model to be translated. On the iPhone, see [Talk on iPhone](#talk-on-iphone).

## Teach it your words

Names of projects, products and people are often misheard. List them in **Settings > Dictation > Words** and they're spelled your way: add "trailmix" and saying "open trail mix" types "open trailmix". If one is still misheard, type what you get instead next to it, under **Also heard as**.

Nekko Agent also picks up names from your projects and from your own messages (never from an incognito chat). **Keep** one to have it corrected every time, or **Ignore** it. This all happens on your computer.

The iPhone has the same list in **Settings > Dictation > Words**, and uses it when it turns speech into text itself. Swipe a word to remove or ignore it; tap one of yours to say how it is misheard. Changing the list needs the computer to be connected. An iPhone with no computer keeps its own list, which joins the computer's when you pair one.

## Narration, voice overs and transcripts on your computer

In a **Voice** chat, open **Configurations**. Choose a language for **Narrate** or **Voice over** to see matching voices. Kokoro speaks English only; other languages use your computer’s installed voices. For a translated voice over, set **Script** to **Translate**, pick **Translate to**, and optionally add a note for your chat model. **Video speaks** sets the source language or lets Whisper detect it. In **Transcribe**, the **Language** row works the same way for the recording.

If a voice-over line is too long for its slot, **Runs long** controls what happens: **Speed up**, **Trim** with the chat model, **Let it run over**, or **Ask me**. With **Ask me**, the result lists the lines and offers fixes individually or together. Translation and shortening send text, not the source audio or video, to the chat’s selected model under its existing privacy settings.

## On iPhone

The message box on iPhone has one microphone. **Tap it to dictate** into the message, **tap it twice to talk** (see [Talk on iPhone](#talk-on-iphone)). While you dictate, tap **Stop** when you're done; nothing is sent until you send it.

While you dictate, a line above the message box says whose turn it is, and the edges of the screen light up to match:

- **Your turn**: your theme's colour, at the bottom of the screen. Nekko is listening.
- **Nekko is thinking**: blue-green, at the top of the screen. It is still listening; what you say waits in the message box.

**What you can say.** Tap **What to say** on that line, or open **Settings > Dictation > What you can say**, for the list of phrases: going back or deleting words, changing a word, punctuation, sending and getting around. In New chat and in chats that run on the iPhone, everything you say is text for the message, so the list there shows punctuation only.

**Punctuation.** On iPhone and Android, say "comma", "period" (or "full stop"), "question mark", "exclamation point", "new line" or "new paragraph" as you talk, without "Nekko".

The first time, a sheet explains both and lets you choose what turns your speech into text:

- **This iPhone**: Apple speech, built in. Nothing to set up, and it works away from your computer. If your iPhone doesn't have your language yet, **Start talking** downloads it first (iOS 26 and later).
- **Your computer**: Whisper or Apple speech there. This row shows only when speech is set up on the computer.

**Start talking** asks for the microphone and speech recognition, then goes straight into what you tapped for. After that the sheet never comes back. Change the choice in **Settings > Dictation**.

Speech turned into text on the iPhone stays on the iPhone, never on a server.

### From the status dashboard

The Lock Screen card no longer has **Talk to Nekko**: it says [what matters now](REMOTE.md) instead. The app-wide voice described here is still in both apps but has no button until it is tested on a real iPhone.

You can say “Nekko” before a status or send command; common transcriptions such as “Neco” work too. Say “comma,” “period,” “question mark,” “exclamation point,” or “new line” to insert punctuation in the message. A voice send still needs an explicit confirmation with the same chat and message.

On iOS 18+, **Talk to Nekko** uses an authenticated recording intent: Face ID/passcode comes before capture. One tap listens until you pause: the card shows **Listening… speak now** with what you can say, and **Hearing you…** once you speak; **Stop listening** ends capture sooner and **Cancel** discards current input. If Nekko Agent can't use the microphone yet, the button reads **Allow microphone**: it opens the app and asks right away (or opens Settings if the microphone was turned off there), since iOS can't ask from the Lock Screen. Then tap **Talk to Nekko** again. The background recording path still needs physical-iPhone verification. On iOS 17, **Open app for voice** opens the chat list without automatic listening. Secondary **Open app** leads to review, questions and approvals.

Dashboard commands are separate from the composer commands above, with **English grammar initially**:

| Say | Result |
| --- | --- |
| `status` | Reports the same computer’s counts, labeling offline/stale or partial information. |
| `send to NAME saying MESSAGE` | Stages a message to a uniquely named chat; nothing sent yet. |
| `confirm send to NAME saying MESSAGE` | Confirms the same exact name and message on the same computer within 60 seconds. |
| `cancel` | Clears pending confirmation; does not recall queued or dispatched work. |

Use the full chat name. Missing/ambiguous names, changed messages and expired confirmations are refused; open the app to review. This is not a free-form assistant and cannot approve tools, stop work or perform other actions. Queued is not sent; sent is not completed. Full captured transcripts are not copied into the Lock Screen payload.

On Android, the notification’s **Talk to Nekko** opens a foreground voice sheet behind the app lock. Unlock, then tap **Listen** explicitly. Backgrounding cancels capture; there is no background microphone. It uses the same grammar and reports a confirmed command as queued, not confirmed delivered/completed. Android phone recognition may use its provider’s network service, unlike iOS’s on-device-only phone fallback. Native tests/evidence and physical microphone/authentication checks for this redesign remain pending on both platforms.

### Ask Siri to start work

On iPhone, start Siri and say **"Nekko"**. "Hey Nekko", "Yo Nekko", "Ask Nekko" and "Talk to Nekko" work too. Siri asks **What should your computer do?** Say it, and a new chat starts on the computer you use in the app, with the model you last picked. The app stays closed: the Lock Screen card shows how it goes. Your iPhone has to be unlocked, or Siri asks you to unlock it. If your computer can't be reached, Siri says so.

Say what you want after Siri asks, not in the same breath: Apple doesn't let an app take a whole sentence like "Nekko, fix the login bug".

To hear how many chats need you, say **"Check Nekko"**.

**Ask my computer** is also in the Shortcuts app and Spotlight, so you can put it on the Action button.

### Hold the Side button (Japan)

In Japan, with a Japanese Apple Account and iOS 26.2 or later, you can choose Nekko Agent for the Side button in your iPhone's Settings, in place of Siri. Hold it and Nekko Agent opens a new chat that is already listening. With the app lock on, Face ID comes first. If you have neither a paired computer nor chats set up on this iPhone, the **Pair** screen shows how to connect a computer instead.

### Talk on iPhone

Tap the microphone twice. The message box becomes the Talk bar, and the chat stays readable above it. In New chat this makes the chat first, with the model, folder and mode you picked, so everything you say is in it.

1. **Your turn**: speak. Your words appear above the bar as you say them, and after a pause they are sent to the chat.
2. **Nekko is thinking**: the agent works. Anything you add is sent as a follow-up.
3. **Nekko is speaking**: the reply is read aloud on the iPhone, and the bar follows along. Then it is your turn again.

The microphone stays on the whole time, and the message box glows while it is. **To interrupt a reply, just start talking**: it stops, and what you say is your next message. If the iPhone's loudspeaker makes it interrupt itself, use headphones or turn the volume down.

Tap **Pause** to turn the microphone off. The reply waits where it was until you tap **Keep talking**.

It goes on until you tap **End**. A silence only makes it listen again. Locking the phone, leaving the app, a call, or switching computers stops it, and the bar offers **Talk again**. What you already sent carries on in the chat.

If the agent needs an approval or an answer, the bar says **Waiting for you**. Tap your answer in the chat and the conversation goes on. Nothing can be approved by voice.

**Translate.** Tap **Translate** in the bar and pick the other language, or say "translate Japanese to English". The bar then listens for both languages, and each reply is the translation, read aloud in its own language. It keeps going, turn after turn, until you say "stop translating" or stop it from the chip. After **End** the chip stays above the message box as **English ⇄ Japanese · Stop**, and typed messages are translated too. This works in chats on your computer and in chats that run on the iPhone.

To hear both languages on the iPhone itself, it needs both of them. On iOS 26 and later a missing one is downloaded. On earlier versions, add it under iOS Settings > General > Keyboard > Dictation, or let your computer do the listening.

**Not checked yet:** a real microphone, speaker or Bluetooth headset on a physical iPhone.

## On Android

The first time you tap the microphone, a sheet explains it: what the phone listens with (its built-in speech recognizer, which may send audio to Google when you dictate, or Whisper on your computer when it is set up) and whether a language needs downloading. **Start talking** asks for the microphone; after that a tap dictates and a double tap talks, with no sheet.

Talk works as on the iPhone: the message box shows whose turn it is, your words as you say them, **Translate**, **Pause** and **End**, and glows while the microphone is on. Silence does not end it. To interrupt a reply, start talking; this needs Android 13 or later and a phone that can cancel out its own voice. On other phones the microphone is off while a reply is read, and the bar does not glow then: tap **Pause** to stop the reading. Words, your commands and translation work as above: add words and commands in **Settings > Dictation**, and say "Nekko, translate Japanese to English" or tap **Translate**. In New chat a double tap on the microphone makes the chat and starts talking in it.

Voice, Talk and translation work in chats on your computer; chats on the phone alone have no microphone on Android. Android 14 and later hears both languages by itself; earlier versions listen in the first one.

## Cancellation and startup safety

Desktop/Local Web UI capture and command handling invalidate pending work when aborted; normal toggle-off still applies the final utterance. A microphone test that finishes opening after its Settings view closes is aborted, and partial audio setup failures release the microphone. The desktop lock bridge also invalidates queued transcripts, so a delayed “Nekko, send it” cannot execute after lock. Browsers do not have that native OS-lock callback.

Android dictation reserves one startup job, ignores stale callbacks/results, and cancels on app lock or background independently of screen disposal. Both phone clients allow 300 seconds for host cold startup, inference and relay overhead. iOS no longer blindly retries a failed or timed-out host transcription and propagates cancellation without fallback. Native build and hardware verification remain pending. See [the readiness audit](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/voice-image-readiness.md).

## Privacy

Speech is turned into text on this computer, by Apple's on-device recognizer or by Whisper running locally. Audio is never sent anywhere and is not kept once it has been turned into text.
