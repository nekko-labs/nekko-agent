# Phone remote control

Drive the Nekko Agent running on your computer from your phone: start and manage chats, watch and guide
training runs and goals, approve risky commands, and get a push when a long run finishes. Inference
and tools always execute on **your** machine, under its guardrails; the phone is a thin client.

To share a chat ID on iPhone or Android, open the chat and tap **More → Copy chat ID**. This copies just the ID, not the title or messages.

## Choose how your iPhone connects

- **Nekko Cloud** is the recommended option for secure access from anywhere. Sign in with the same account you use on the computer. Eligible computers with Remote access and account devices enabled appear without a pairing code.
- **Tailscale** uses your private tailnet. Sign in on both devices, turn on Remote access through Tailscale on the computer, then choose **Pair a device**. Scan the QR code or paste the link on your iPhone.
- **Direct Connect** works without internet once a LAN relay is running. Keep both devices on the same trusted local network. On the computer, use **Settings → Remote access → Use your own relay** and enter the relay's private address. Choose **Pair a device**, then scan or paste the link. Use a link whose addresses are all local. This doesn’t use the desktop’s Tailscale relay or Nekko Cloud.

## Permissions on iPhone and iPad

After pairing your first computer, the permissions checklist explains what Nekko uses and why. Tap an item to allow it, or **Continue** and decide later. Existing users can open **Settings → Device access → Permissions** without repeating onboarding.

- **Notifications** let you know about approvals, questions, and finished or failed replies. On iPhone, chats, sub-agents, and automations waiting on the same computer share one notification. When a wait is answered, it moves quietly to another wait or clears if none remain. Finished and failed replies share a separate notification per computer that counts the chats. Choose the kinds in Settings. Permission alone does not guarantee delivery: your computer and relay must also be reachable, and iOS notification settings still apply.
- **Local Network** finds nearby computers and reaches local connections. Looking does not pair. iOS does not expose a simple authorization status, so no discovery result means access is not verified, not necessarily denied. Check system Settings and your computer's network visibility.
- **Optional tools:** Live Activities, camera for QR pairing, microphone and on-device speech recognition for dictation, device authentication, and add-only access to save images to Photos. Checking authentication does not change App lock. Live Activities has a separate system setting and app content controls.

Denied access can be restored in system Settings. If Settings opens its home page, find Nekko Agent there (under **Apps** on newer iOS versions). Device restrictions or missing hardware may prevent a feature. Photo and file pickers need no blanket library or storage permission. Allowing microphone or speech access here does not start recording. You can revisit the checklist at any time.

## Pending answers and approvals on iPhone and Android

If your computer is reconnecting, you can still submit an answer or a one-time **Allow** or **Deny** response inside its chat. It appears as a pending response message with its request identifier and stays on your phone when you leave the chat or restart the app.

The phone tries again when connected, but only while the exact original question or tool call is still pending on that computer. **Retry** tries delivery again; **Cancel** removes an unsent response and lets you answer the original request again if it is still waiting. A response already sending cannot be recalled. After confirmation it reads **Sent** (on Android the message then leaves the message box; the chat shows the result).

If the request changed or was answered elsewhere, the message says **No longer pending** instead of applying your answer to a different action. If the connection dropped after the computer accepted it, the phone may not be able to confirm delivery; a missing request is not treated as proof that this phone sent it. **Always allow this tool** changes, voice actions, and responses from Monitors still need a live connection.

## Draft photos and appearance on iPhone

On iPhone, **+** lists what you can add first (Photos, Files, Paste image), then the chat's tools, and last **Mode** in New chat (or **New chat** inside a chat), which opens into Agent, Photo and Video. **+ → Files** sends any file up to 50 MB to your computer, which attaches it to the chat so the agent reads it with your next message. A file goes as soon as you pick it in a chat, or right after a new chat starts; it needs your computer connected.

Photos added with **+ → Photos** or **Paste image** appear inside the message composer, above the message. Tap a thumbnail to preview it, or its remove button to leave it out. Adding or removing a photo saves the draft immediately on the phone; reopening the app restores its text and attachments. Photos stay local until you send the message.

**+** starts with what the desktop's create menu has: **Agent** (a chat), **Photo** (an image chat), **Video** (a video chat) and **Terminal**. In New chat, Agent, Photo and Video choose what the new chat is; in a chat they open a new one of that kind, and Terminal opens that chat's terminals. Image and video chats run on a paired computer.

On iPhone and Android, open **+ → Skills** or **+ → Saved prompts** in New Chat or an existing agent chat on a connected computer. You can also type `/` and start typing a name. A saved prompt becomes editable text. A skill appears as a removable chip and runs only after you send. A selected skill stays with the computer you picked it from.

If your signed-in profile has a name, Nekko uses your first name in its New Chat greeting. The greeting is app text: it isn't added to your message or sent to the model.

After a reply, an empty message box shows the model's likely next message as its placeholder, as on the desktop. Tap the arrow at the end of the box to type it in, then edit or send it. Nothing is sent until you do. While the keyboard is up, the button just above it hides the keyboard.

The primary Home Screen icon follows iOS icon appearance: the light version keeps the white Nekko outline on plum, and the dark version uses the brand-plum outline on charcoal. Choose **Dark** or **Automatic** in the Home Screen customization controls. The seasonal alternate icon is unchanged.

## Replying when two computers show the same chat

On iPhone, iPad and Android, opening a chat listed by both its original computer and a computer with a synced copy uses the original. Your reply runs there with that computer's models, folders and tools.

If only the synced copy is available, you can read it, but changing the model cannot make it writable. Check **Computers** for the original computer, reconnect it and reopen the chat. To work on a different computer instead, start a new chat there.

## Reconnecting and reading replies on iPhone and iPad

When a paired computer is unavailable, New chat says that prompts you send wait on this iPhone or Android phone. You can write your message and choose Send while waiting; the queued text stays on this device until the computer reconnects. Drafting without choosing Send does not queue or send a message. A chat with extra folders or other choices that need confirming waits too; when the computer is back, open the phone app and it asks for Face ID or your screen lock before starting the chat. Image chats keep their own reconnect instructions.

On iOS 18 and later, an open computer chat follows the measured growth of the reply while you are at the end. On iPhone and Android, scroll into history to stop following, then tap **↓ Scroll to latest** above the message box to resume. It also works in finished chats and chats that run on the phone. iOS 17 retains the previous scrolling implementation. The reconnect ellipsis stays still with Reduce Motion enabled.

If a reply stopped early, the chat says why under it: your usage limit was reached (and when it resets), it was paused, cut off, or failed. **Retry** or **Continue** picks up from the work saved so far, without a new message. If you changed the model, effort, mode or other chat settings since, the button reads **Continue with changes** and the reply goes on with them. After a reply you stopped, or one that was cut off, **Edit message** lets you reword what you asked: **Save & send** replaces your message and everything after it. To have a chat continue by itself when a limit resets, set that on your computer.

When a reply offers several suggestions as a checklist, tick the ones you want, add a note if you like, and tap **Send**: your picks go as your next message.

## Groups on iPhone

New chat-list groups start folded. Tap a heading to reveal its chats or fold it again. Your last choice for each group is remembered on this iPhone or iPad, including after leaving the list or restarting the app; it does not sync to your computer. Its activity icon stays visible while folded, showing attention, working, watching or done. Search temporarily reveals matching chats without changing your saved group choices. General and ungrouped chats stay visible, as does the separate Needs you section.

Inside a conversation, related tool calls fold under a purpose heading with an icon for reading, searching, editing, checking, running commands or other work. Running dots and failure text remain visible beside that purpose. Failed groups start open so errors are not hidden; you can fold them yourself.

## From another computer

A desktop can connect to another computer the same way a phone does (Settings, Computers). It uses the same sealed relay, the same Read and Change switches, the same activity list and the same revocation, and it can do more: read tool output whole, compact a chat and accept changes.

**Without pasting a link.** On the computer you want to reach, make a link (Settings, Computers, *Make a link*). For the ten minutes it works, a computer on the same Wi-Fi finds it under *Add a computer*, *On this network*. Click **Connect** there and both screens show the same six digits. If they match, tap **Pair** on the first computer; if they don't, tap **Don't pair**, because something between the two swapped keys. Nothing is shared before **Pair**. This uses the local network, so on Tailscale alone paste the link instead.

**Treat a connected computer like sitting at this one.** A phone asks for Face ID or the passcode before a change. A computer does not: the check is its own screen lock. It can start a chat in No restrictions mode, and an agent in No restrictions mode can do anything your account can on this computer, including reading files and keys. It can also add this computer's folders to a chat and clone repositories here with your connected GitHub or GitLab account; turn off **Change** for it to stop that. So a stolen, unlocked laptop can act on your other computers until you revoke it under *Paired devices*. What the computer can't do directly is call the app's own settings for provider keys, sign-ins and remote access, open a terminal, or attach a file from this computer to a chat.

If you turn on step-up (Settings, Security), raising a chat's mode from a computer is refused until you confirm it on this computer.

**Missing a running agent?** Click **Refresh** (just left of the view options in the Agents sidebar). It checks for changes to enabled Nekko Cloud sync data and reads live activity from connected computers. Synced chat history is not live activity. A computer that doesn't answer within 15 seconds is listed as not refreshed, so the button never waits on it for long. If a computer can’t be reached, check **Settings > Computers**. For a Tailscale route, make sure Tailscale is connected on both computers and the other computer is awake.

**Continuing a live chat.** Open the chat from the Agents panel and reply as usual if the other computer is online and allows changes. The reply uses the model and account on the computer that owns the chat. You do not need that model or account set up here. If its model is no longer available, choose another from that computer’s providers in the chat.

**Watching another computer.** Once a computer is connected, the Monitors panel has a switch beside its title. Pick the computer, and Hardware, Local models and Utilization all read that one: its CPU, memory and GPU, the models its Model Server holds, and its cloud plans' quota and token use. A model's Settings, Open Model Server and Manage providers stay with this computer, so they hide while you watch another.

**Its Model Server from here.** While the Monitors panel watches a connected computer, Local models can load a model there, unload one or all, and set how many stay loaded, when an idle one unloads and whether a chat may load one, unless that Model Server keeps its own model settings.

**Managing its models from here.** When both computers are signed in to the same Nekko Cloud account, open **Models** and pick the other computer under *Local model server*. You can star its models, set its default, delete one, search Hugging Face and download to it. Deleting always asks first and names the computer. In a chat that runs there, right-click a model in the picker for the same. Stars and the default are saved on that computer, so all your computers show the same ones. A computer paired with a link that isn't on your account can use the models but not manage them. Turn off **Change** for a computer to stop it.

**Using its models from here.** Each connected computer adds its Model Server to your model picker, so a chat on this computer can use a model running there. Only that computer's Model Server is reachable this way: a Claude or ChatGPT plan stays on the computer it signed in on. To stop this, turn off *Let connected computers use these models* on the Model Server's Server tab.

**Create a fleet.** With a supported plan and an unlocked account, open Settings > Account > Fleet, choose **Create a fleet** (**New fleet** once you have one), and give it a name. Nekko Agent then asks whether to add this computer, and asks again once on each other computer you sign in on. If adding fails, the prompt returns the next time you open Nekko Agent. After **Not now**, turn on **Share this computer** there whenever you like. Creating a fleet does not share your chats or computers by itself. If Fleet management says it cannot load your fleets, choose **Try again**. On the Fleet page, **Set up** and then **My team or company** does the same in steps: name the fleet or accept an invitation, share computers, invite people. The page's **Team** tab shows the fleet afterwards, and its **Computers** tab lists the computers of all your fleets together.

**Your account's computers, with no organization.** Sign in to the same Nekko Cloud account on two computers (Pro or Team, sync on) and turn on **Remote access** on the one you want to reach. Within a few seconds the other one lists it under Settings, Computers as *From your Nekko Cloud account* and shows its chats live in the Agents panel: you can send, approve a tool call, or answer the agent's question from either. A chat that synced over before the link opened switches to the live chat by itself. Nothing is paired and nothing is saved; the computer goes when either side signs out or locks, or Remote access goes off there. To require pairing instead, turn off **Devices on your Nekko Cloud account connect without pairing** in Remote access on the computer being reached.

**Your own computers, with no link.** When your computers share themselves with your organization in Nekko Cloud, any of them signed in to the same account and unlocked can open a chat on another without a pairing link. In the organization's Computers list, hover one of your own online computers and choose **Open chat**. It connects with your account's keys, adds the computer to Settings, Computers (as *Opened from your organization*) and opens a new chat there. The other computer needs **Remote access** on; otherwise its row says so. A teammate's computer is listed but can't be opened. Nothing is paired and nothing is saved: the link ends when you restart, sign out or lock, and the other computer cuts it within 15 seconds if it stops sharing, signs out, or your account removes this device. The same rules apply as for any connected computer above.

**Reading its chats while it is offline.** This computer keeps a saved copy of the other computer's recent chats: each chat you open, and its 12 most recently changed chats while it is online. When that computer is asleep or switched off, its chats still open here from the saved copy, under *Saved copy from 10:42. It updates when MacBook Pro is back.* The live chat replaces it once the computer answers. Up to 30 chats and 30 MB are kept per computer. Photos, screenshots and incognito chats are never kept. Forgetting the computer deletes its copies, and so does signing out of your account for a computer reached through it. A computer of your organization keeps no copies here.

**Keeping a computer awake for its agents.** A run you start on another computer stops when that computer falls asleep. On the computer that runs the agents, turn on *Keep this computer awake while agents run* (Settings, Computers). While any agent runs there it won't go to sleep on its own, and once the last one finishes it sleeps as usual. Closing the lid still sleeps it.

## How it works

```
[ Phone ]  --TLS-->  [ relay ]  <--outbound WSS--  [ your computer (agent) ]
```

- Your computer **dials out** to a relay and claims a room. No inbound ports, no port-forwarding.
- Your phone connects to the same relay with the pairing credentials.
- Every payload is **end-to-end encrypted** (AES-GCM) under a key made fresh for that one connection.
  The relay routes ciphertext; it cannot read prompts, replies, files, or model output. The one
  exception is the short Lock Screen status, if you turn it on (see [what the relay does see](#what-the-relay-does-see)).
- Your computer **proves who it is** on every connection, with a key your phone pins when it pairs.
  Anything that can't prove it gets no prompt and no pairing code
  ([decision 0041](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0041-a-computer-proves-itself-and-every-connection-has-its-own-key.md)).
- The relay never receives the pairing secret. Both ends present a room credential derived from it
  under its own label (HMAC-SHA256 over `nekko-relay-auth:<room>`), which lets the relay match a phone
  to its computer but gives it nothing the encryption key can be derived from
  ([decision 0036](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0036-the-relay-sees-a-derived-room-credential-never-the-pairing-secret.md)).
- On top of the encrypted transport, every device must pass a **handshake against your computer's
  device registry**: new devices enroll only through a **single-use pairing code that expires in
  10 minutes**, and your computer answers each device individually (never broadcast).

## Pairing a phone

**With Nekko Cloud you don't need to pair.** Sign in to the same Nekko Cloud account on the computer and on the phone (Pro or Team, with sync turned on), and turn on remote access on the computer. The phone finds the computer and connects through Nekko Cloud Relay, end-to-end encrypted. A phone you paired before also picks up the relay this way, with no new code. To require pairing for every device, turn off **Devices on your Nekko Cloud account connect without pairing** in Remote access. Pairing, below, is for Tailscale without Nekko Cloud and for a phone that isn't signed in. (Needs the iPhone and Android app versions that read your account's computers; see [the spec](../spec/platform/nekko-cloud-relay.md).)

1. On your computer: **Settings → Phone pairing** (second in the left-hand list), then in **Remote access**
   tick how phones connect under **Phones connect through**: **Tailscale** (free, needs the Tailscale
   app on both), **Nekko Cloud Relay** (Pro: works anywhere, nothing to install; *Coming soon* until it
   is running), or both. Then **Turn on remote access** and **Pair a device**. The ticks stay on the
   page, so you can add or drop a way later without turning anything off; a phone keeps working as long
   as one of the ways it was paired with is still ticked. A self-hosted relay goes under **Use your own
   relay**. The QR appears right under **Pair a device**.
2. On your phone: scan the QR in the Nekko Agent app (**Computers → Pair a computer**), or with the
   phone's camera app, which hands the `nekko-agent-pair:` link to the Nekko Agent app. Without the
   app, the pairing link also opens the web app in a browser over the relay, but it is limited to
   what a phone may do (below), so most desktop screens there are unavailable. Hold the phone about
   20 cm from the screen: the app zooms in a little on phones whose camera cannot focus closer.
3. The phone celebrates for a moment (*You're connected!*; tap anywhere or **Let's go** to carry
   on), and the phone shows up under **Paired devices**, with a live connection dot.

**Updating from a version before November 2026:** the first time your computer starts with the
update, it replaces its pairing secret (the phones it knew stay listed). Each phone then says the
pairing key changed: pair it again with a fresh QR from **Pair a device**. Pairing also enrolls the
phone's own device key, which signs every connection from then on, and gives the phone your
computer's key, which proves your computer on every connection. Phones and the computer
both need the update: an older app cannot connect to an updated computer, and an updated app
cannot connect to an older computer.

### Re-pairing and naming your computer

For a phone already listed in **Paired devices**, click **Re-pair** beside its name and scan the
fresh QR from the phone. You do not need to revoke it first, and your other phones stay paired.
iPhone and Android update the existing computer when its identity key is unchanged, even after a
relay address changes, keeping its nickname and saved data.

**Computer name** in the same settings card starts with your computer's system name: the name in
**System Settings → General → About** on a Mac (such as "Philip's MacBook Pro"), the pretty hostname
on Linux, and the PC's name on Windows. Enter a name and click **Save name**, or clear it to use the
system name again. The phone learns it when it connects or refreshes. You can still use **Rename**
on the phone for a nickname just on that phone (on the iPhone it is also in the New chat device
menu); that nickname is kept when the computer's shared name changes or you pair it again. Clear the
nickname to go back to the computer's own name.

A full reset or **Sign out all phones** changes the computer's identity key as well as its pairing
credentials. For safety the phone does not merge different keys just because their names match.
Remove the obsolete computer entry on the phone after pairing the reset computer. The same applies
to old duplicates that were saved with different identity keys.

## iPhone computer controls (in progress)

In **Computers**, each paired computer has a connection switch. Turn it off to disconnect without forgetting the pairing; the phone will not reconnect automatically until you turn it back on. Re-pairing explicitly enables it again. On the computer's page, **Models** starts collapsed; expand it and use **All**, **Cloud**, or **Local** to narrow the list.

A separate Nekko Cloud group is off by default and appears only when fleet access is enabled, you are signed in, and the fleet list is fetched successfully. The current iPhone app source does not yet offer a switch to enable fleet access. Viewing the group does not create or pair a cloud computer. This is separate from encrypted chat sync.

The computer's **Nekko Agent service** section can show status and supported update actions. To allow changes from an eligible phone, the owner must first turn on **Manage service from phone** in desktop Settings under System. It is off by default and separate from the permission to quit. Phone permissions and security checks still apply. Restart and install ask for confirmation and may interrupt chats; an accepted request is not proof it finished. Reconnect and check the status and version. These controls do not restart your operating system. Unsupervised or headless restart and install are not supported.

These iPhone and desktop controls are implemented in source for [#2053](https://github.com/nekko-labs/nekko-agent/issues/2053), with native build and visual checks still in progress. Real installations and live cloud have not been tested. Android equivalents are a follow-up tracked under that issue until a separate issue exists.

## iPhone chat controls

New chat and phone-only chat support Markdown formatting while you type. Effort is a gauge, including in Simple mode. The permission picker shows separate icons and single-line choices: **Always ask**, **Ask when it matters**, and **No restrictions**. On the iPhone, choosing **No restrictions** first shows **Turn on No restrictions?**: in that mode the agent never asks, so a web page or tool output it reads can get your files or data sent out. **Keep asking** changes nothing. The same warning shows for the chat's tool policy in Expert's menu, in New chat and for the default in **Settings → On <computer>**. **Don't warn me again** applies to this iPhone only; **Settings → Security → Warn before No restrictions** turns it back on. When an MCP tool waits for approval in a chat that read the web or a tool's output, the iPhone's approval card also offers **Always allow this tool**: it allows the call and stops asking for that tool in this chat (other tools still ask), after Face ID or your passcode. [Talk](https://nekkoagent.com/docs/voice#talk-on-iphone) is separate from draft dictation.

The chat list defaults to **Status**: Needs input, Draft, Building, Verifying, Watching and Done. Existing saved view choices stay intact. Empty groups disappear unless you turn on **View options → Show → Always show groups**. Status moves animate; Reduce Motion disables that movement.

Each chat row on the iPhone and on Android reads like the desktop's agent card. Under the title: the provider's logo and the model (*Opus 5.5*), then, while the chat is still in progress (working, waiting on you or watching), how full its context window is, such as *45k/1M*, in green, amber from 60% and red from 85%. At the bottom right, a chip for its pull requests: the one that matters most (open before draft, merged or closed), with GitHub's glyph and colour for its state, and *+2* when there are more. **View → Card details** turns each of these off.

On the iPhone a row is two lines at most, with no preview of the conversation and no divider lines: the title and when it last moved, then those facts. Under a chat, each sub-agent it spawned gets its own line, hanging from the chat on a thin tree line as on the desktop, with its status, its title and, at the end, the model it runs on (*Haiku 5.5*). Tap one to open the sub-agent's chat; **View → Card details → Sub-agents** hides them. Android still shows the preview and no sub-agent lines.

**Configurations** lists the folders and repositories in the chat, the main one first. Tap × to take one out, or **Folders** to open the list: what is in the chat is on top, and a tap adds one of the others. **Add a folder** takes a path on the computer, and in a started chat **Add a repository** clones one from your connected GitHub or GitLab account. Starred ones are connected in every new chat, the first as the main folder; what you pick for a chat replaces them. To remove a saved folder from the computer's list, open **Files**. Removing never deletes files. Changing supporting folders may ask for device authentication; a chat started offline keeps its folders and asks once the computer is back.

## The phone app

> **Native apps.** The phone apps are moving to platform-native code: Kotlin / Jetpack Compose in
> `apps/android` (pairing, chats, live replies, approvals and questions; direct cloud text chats in progress for #2414, not released) and
> SwiftUI in `apps/ios`. The Expo app described below stays as the reference until they reach parity.
>
> **Chats on this phone (beta, iPhone and Android).** Off until you turn it on: **Settings → Beta →
> Cloud models on This iPhone** (**This phone** on Android). With no computer paired, the iPhone's
> welcome screen offers **Or try a model provider on this iPhone (beta)**, which turns it on. Turning
> it off hides This phone in Chats and Run on and the **Models on This phone** page, and stops a reply
> that is coming in; your providers, keys and chats stay for when you turn it back on. A phone that
> already had a provider or a chat before the setting existed starts with it on.
> Then, from Chats, choose **This phone**, even with no paired computer or provider. Add a provider there:
> Claude API, OpenAI, OpenRouter, Google Gemini, Ollama Cloud, Claude in Amazon Bedrock (Mantle
> Messages), Claude in Microsoft Foundry, Claude on Vertex AI, or an HTTPS OpenAI-compatible API.
> OpenRouter is one tap: **Sign in with OpenRouter**, approve in the browser, done. For the Claude
> API, OpenAI, Gemini and Ollama Cloud, tap **Open** to reach the key page, copy a key, come back and
> tap **Paste**; Nekko checks it and connects. A wrong key is turned down before anything is saved.
> For the others, supply your own API key or access token (optional for compatible APIs). Then
> choose a model and start a streamed text conversation.
> Test, replace the key, disable/re-enable or remove a provider; Stop cancels a reply and Retry
> replaces its last attempt. Fixed-catalog Test requests can incur a small provider charge.
> Keys and local transcripts are sealed with Android Keystore-backed encryption. Requests go
> directly over HTTPS to the configured provider, never through a computer, Relay or Nekko Cloud.
> This is not the end-to-end encrypted computer-chat path: the provider sees the conversation and
> may retain it. Forget deletes only the local transcript. Removing a provider deletes its key but
> keeps read-only transcripts. Failed storage writes can prevent durable deletion; partial streamed
> text can be lost on process death. No tools, attachments, local models, subscriptions or sync.
> Expanded/book layouts show list and chat around a reported hinge; tabletop separates transcript
> and composer. Physical posture transitions and OEM keyboards remain untested. Forms are English-only.
> Foundry requires a deployment matching an offered model ID; Vertex tokens need manual renewal.
> Synthetic tests do not establish live provider entitlement. See the
> [Android specification](../spec/phone/android-direct-cloud-chats.md) and the
> [beta setting](../spec/phone/phone-cloud-models-beta-setting.md).
>

> The Android app's look is chosen on the phone: **Settings → Appearance → Theme** offers
> **Match this phone** (the default: light or dark as the phone is set), **Light**, **Dark** and the
> desktop's themes, kept on the phone. It no longer follows the computer's own theme (removed
> 2026-11-26: the desktop's look didn't fit the phone), so it doesn't read the computer's theme at all.
>
> The iPhone app has the desktop's themes too: **Settings → Appearance → Theme** offers **Match my
> computer** (the computer's preset, mode and accent), **Match this iPhone**, **Light**, **Dark** and
> every desktop preset (Nebula, Terminal, Nord, Solar, Lilac, Lavender, Ember, Spooky, Winter and the
> experimental families). In October, **Spooky** also switches the app icon to a limited fall
> version; iOS confirms the change, and the usual icon comes back with any other theme or after
> Halloween. On Android the icon switches the next time you leave the app, and its launcher icon
> also has a dark version (a solid plum tile with a pink cat) when the phone is in dark mode.
> The iPhone app speaks the desktop's languages (English, Spanish, French, German,
> Portuguese, Japanese and Chinese): it follows the iPhone's language, and **Settings → Appearance →
> Language** opens iOS Settings to pick one for Nekko Agent alone.
>
> On the iPhone, **New chat** remembers the last folder selected for each computer, even after
> starting a chat or relaunching the app. **No folder** is remembered too; unfinished drafts keep
> their own folder choice. Forgetting a computer removes its remembered folder.
>
> On the iPhone, **New chat** also picks the **Effort** (the levels the chosen model takes, or the
> computer's default) and **Run on**: which paired computer (or Nekko Cloud machine) the chat
> runs on, offered whenever there is more than one, each with its connection state. It starts on
> the computer the chat list was showing, or the one used last when the list shows every
> computer. Choosing another computer shows its models and folders at once, since every paired
> computer is already connected; what you typed stays.
>
> **Automatic** (iPhone and Android): with a **local model** (Ollama, LM Studio, llama.cpp, vLLM) and more
> than one paired computer, **Run on** starts on **Automatic**. The phone asks each online
> computer whether it is in use (a chat replying there, or someone at its keyboard) and starts the
> chat on a free one, with the same model if that computer has it, else the last one used there,
> else one it already has loaded. The line under the options says what it picked and why
> (*Auto picked Studio Mac: MacBook is busy.*). When every computer is busy, or none other can run
> a local model, the chat stays on the one used last. Choosing a **folder** decides the computer
> (the folder lives on it), and picking a computer by hand turns Automatic off for that chat;
> choose **Automatic** again to go back. New chat opened from one computer's list starts on that
> computer. Chats on cloud models are not moved. A computer tells the phone only yes/no answers
> (in use, a chat replying, no keyboard, on battery or hot), never how long it has been idle,
> its battery level or its temperatures.
>
> On the iPhone, the model list opens on **All**, with **Cloud** and **Local** beside it at the
> top, as on the desktop: Cloud lists the computer's cloud providers, Local its local model
> servers (llama.cpp, Ollama, LM Studio, vLLM), starred models included. Switching tabs only
> filters the list; it picks nothing. A chat on this iPhone uses cloud providers only, so its
> Local tab says to start the chat on a computer for local models. On Android the computer's
> model list (New chat, and a chat's Model and effort sheet) has the same **All**, **Cloud** and
> **Local** buttons above it, opening on All.
>
> **Every computer at once** (iPhone): the chat list shows the chats of every paired computer
> together, each row naming its computer, and the pill above the list filters it to one
> computer (**Show chats from**). The phone stays connected to every paired computer and
> reconnects to each by itself, so there is no Connect button: opening a chat on any computer
> works straight away. A slim row under the title shows every paired computer with a dot and its
> name (green online, a ring while connecting, amber offline, red refused). A problem adds one word,
> such as *offline* or *refused*; tap it to read one line and the fix (**Retry**, **Pair again**,
> **Open Tailscale**). A computer that only Tailscale reaches also says *offline* while
> Tailscale is off on the iPhone, and offers **Open Tailscale** when you tap it. On a computer's page,
> **Connect through** lets you pick Tailscale, Nekko Cloud Relay or both for that computer (at
> least one stays on, and a kind the pairing code did not carry says to pair again to add it).
> Computers and the computer's page offer **Reconnect** too.
> Each row shows where its chat runs: the computer's icon in its colour (as on the desktop) and
> its name. **View → Group by → Computer** puts a heading over each computer's chats, and
> **View → Show** turns the computer's name and icon off.
>
> **Settings on the iPhone** (iPhone): your Nekko Cloud account is the first row, like the Apple Account in iOS Settings; tap it to sign in or open sync. **Computers** come second, each computer a row you tap for its page, with a plus to add one. **Models on This iPhone** lists your providers the same way.
>
> **Chats on this iPhone** (iPhone): the phone can run chats itself, with no computer, on a cloud
> model provider. Add one in **Settings → Models on this iPhone**: the Claude API, OpenAI,
> OpenRouter, Google Gemini, Ollama Cloud, Claude in Amazon Bedrock, Claude in Microsoft Foundry,
> Claude on Vertex AI, or any OpenAI-compatible server over https, with your own key. Each provider
> shows its own logo, the same marks the desktop uses. Tap a provider's button to add it; each
> provider you have is a row that opens its page (on or off, Test, New key, Remove). Choosing the
> Claude API first shows its options: an API key works, while the Claude subscription is dimmed,
> because Anthropic doesn't allow it from a phone. OpenRouter is
> one tap: **Sign in with OpenRouter**, approve in the browser, done. For the Claude API, OpenAI,
> Gemini and Ollama Cloud, tap **Open** to reach the key page, copy a key, come back and tap
> **Paste**; Nekko checks it and connects. The key stays in this iPhone's Keychain
> and goes only to that provider; it is never sent to your computer, the relay or Nekko Cloud.
> Then pick **This iPhone** under **New chat → Run on**. These chats sit in the same list as your
> computers' (marked *This iPhone*), have no tools, and are kept on this iPhone only. The Claude
> and ChatGPT subscriptions and local model servers still need a computer.
>
> **Model on device** (iPhone): New chat shows the model and where it runs on one line, such as
> *gpt-6.1-sol · OpenAI ⟶ This iPhone*. Tap the model to change it, or the device to choose
> another computer or This iPhone. Until you send your first message, New chat also shows **Nekko
> can do more with these**: pair a computer, add a folder, connect a git provider and connect a
> task tool. Each row opens its setup and ticks when it's done. Later, while no computer, folder or
> git provider is connected, one line offers **Connect**. Close either with **×** (and **Undo** if
> you change your mind); it stays closed on this iPhone.
>
> **The side panel** (iPhone): the button at the top left of the chat list, or a swipe right
> anywhere on the list, opens a glass panel over it: **Search** and **New chat**, then **Agents**,
> **Library**, **Code** (Git, Automations, Logs) and **Extras** (Computers, Models on this iPhone,
> Connectors, Send feedback). Your recent agents come next, and your account and **Settings** sit
> at the bottom. Tap beside it or swipe it left to close it. On a chat, keep
> swiping right past **Menu** to **Pin** it instead; you feel each step. Android works the same way. With more than one computer, **Show
> chats from** in the Agents page's filter menu picks whose agents the list shows.
>
> **Library** (iPhone and Android): what your agents make on computers with Nekko Cloud sync on, as cards grouped
> by kind, Designs first. The chips under the search jump between groups and follow as you scroll;
> each group shows 12 cards, and **Show more** adds up to 100 and says how many. Pictures load as a
> card comes near the screen. The first time Library has files, Nekko welcomes you and offers a short
> tour he runs one tap at a time, on an example file (nothing real is opened, shared or sent): tap
> anywhere or **Next** to go on, **Back** to go back, **Skip** to leave. **Watch the tour** in the
> **•••** menu plays it again. With Reduce Motion (Android: Remove animations) the welcome starts finished and the
> tour cuts between steps; VoiceOver or TalkBack reads each step and stops only on Back, Next and Skip.
>
> **Sharing a file** (iPhone and Android): open it in Library and tap **Share**. Add people by name or email and
> **Send invite**, choose who else can open it, or **Copy link**. The file is sealed on the phone and
> the key is only in the link. **Stop sharing** ends it at once, with **Undo**. Sharing needs a Nekko
> Cloud plan that includes it; **Send a copy** hands over the file itself and needs nothing.
>
> **A shared link** (iPhone): on a Nekko Cloud share page, **Open in Nekko Agent** opens the app on
> **Library**, where a card shows the file downloading from Nekko Cloud and unlocking on the iPhone,
> then the file opens in the viewer its kind uses. It is unlocked on the phone with the key
> from the link, so Nekko Labs never sees it. A share anyone with the link may open needs no sign-in;
> one for certain people asks for the address the invite went to and emails it a code, then opens the
> file with a free account or without one. You can also view it on the web. The copy stays in Library as **Shared with you** until **Remove from Library**.
>
> **Connectors** (iPhone): **Settings → Connectors** (or **Extras → Connectors** in the side panel)
> connects this iPhone to a git provider (GitHub, GitHub Enterprise, GitLab, Bitbucket) and to
> project tools (Linear, Jira, Floop, Asana, ClickUp, Trello, Todoist). Each token stays in this
> iPhone's Keychain and goes only to its own service; your computers keep their own connectors.
> **Connect** opens a sheet that says what the service lets Nekko do, then asks for its token.
> Connect checks the token first and says who it signed in as. Each service is shown with its own
> logo.
>
> **Connectors** (Android): the same page under **Settings → Connectors**, with the same services and
> logos. Each token is sealed on the phone by its keystore and goes only to its own service over
> https. With more than one git provider connected, **Pull requests from** picks the one Pull
> requests lists.
>
> **The side panel** (Android): the pill at the top left of the chat list opens the same glass panel as
> the iPhone's, with the same rows. Back closes it (it never opens from the left edge, which is Back).
>
> **A shared link** (Android): **Open in Nekko Agent** on a Nekko Cloud share link's page opens the
> file in **Library**. A card shows it downloading from Nekko Cloud and unlocking on the phone, then
> the file opens, with **View on the web** and **Remove from Library**. A link anyone may
> open needs no sign-in; one for certain people asks for the address the invite went to and emails it a
> code, then opens the file with a free account or without one.
> The copy stays in Library under **Shared with you** until you remove it.
>
> **Editing a shared file** (iPhone and Android): with **Can edit**, a text file shared with you has **Edit**. What you type is kept on
> the phone and sent when you pause, tap **Done** or leave. If someone else changed the same lines, choose **Keep mine** or
> **Use theirs**. To let someone edit your file, tap their role under **Share**, or pick **Edit** under **Who can open it**.
> Their edits show on your phone; the file on your computer doesn't change.
>
> **Pull requests** (Android): **Git** in the side panel, as on the iPhone: **Mine** and **Projects**,
> filters, **Add a repository**, and the same one-tap prompts. A prompt opens New chat on the
> computer whose folder holds the repository, with the words filled in; nothing is sent until
> **Start**.
>
> **Pull requests** (iPhone): **Code → Git** in the side panel. **Mine** lists the open pull requests to
> review, opened by you and assigned to you on the selected git provider; **Projects** lists the
> ones in the repositories your computers' folders hold, plus any you add. Tap one for **Review
> it**, **Fix the failing checks**, **Address the review comments**, **Summarize it**, **Update
> from the base branch** or **Ask about it** (also on touch and hold, and swipe right to review).
> Each opens New chat with the prompt written, on the computer that has that repository and in
> its folder; nothing is sent until you tap **Start**.
>
> **Simple and Advanced** (iPhone and Android): on iPhone the chat's **More** menu (or the chats list's view menu) picks the
> mode; on Android the switch at the top left of a chat does. The phone remembers it. On an open folding phone each chat pane has its own switch, shown as a dial icon. Both modes show, as the message box's bottom row, one control for the chat's **model
> and effort** (the model's name over a thin effort bar, one step per level; tap it to change either) and the chat's
> **context window** (a ring that fills as the window does, green, amber from 60% and red from 85%,
> with the tokens in use; Simple shows the ring alone). Tap it to see what fills it, as on the
> desktop: where the numbers come from, a bar in each source's colour, a row per source, Free space
> and Total in use. New chat shows the same row, with the computer the chat starts on; its ring
> counts what the chat starts with plus what you type. **Advanced** adds a monitor under the chat's title: your computer's CPU, memory,
> GPU and GPU memory as dials (with temperatures where the computer has sensors) and how many
> models its Model Server holds. Tap it for the whole monitor: each loaded model with where it
> runs (GPU, GPU + CPU, CPU), its context size and memory, and **Unload**; models still loading;
> how much of the memory for models they take; and this chat's context. The monitor is read every
> few seconds only while Advanced mode is on and a chat is open.
> **Advanced Configurations** (iPhone and Android): in a chat, the Configurations sheet's Advanced view has every row of the
> desktop's Advanced panel, in its groups. *Environment*: where it runs, **Use worktrees**, **Folders** (add one, or remove one
> other than the main folder) and **Memory**. *Run with every chat*: **Skills** and **Saved prompt**. *Privacy*: **Incognito**,
> **Read other chats**, **Internet access**, **Approvals**, **Tools**, **MCP servers** and **Connectors**. *Approach*:
> **Orchestration mode** (No subagents, Swarm only, Optimized) and **Code mode**. A row that can't change with the chat's
> settings stays and says why, as on the desktop: for example Use worktrees once the chat has started, or Code mode for
> Claude Code. Where a chat runs is set when it starts; start a new chat to run it elsewhere. New chat's Advanced view has the same
> rows, and there you can still choose the computer, the main folder and worktrees. Your choices stay with the draft and
> apply before the first message.
> **The agent's plan** (iPhone): as on the desktop, the agent's plan sits behind the top of the
> message box. Folded, it shows the step being worked (its kind, such as Build or Verify, and
> *2 of 4*) and chips for it: sub-agents, its check, the PR it opened with its CI, and the task it
> is for. Tap it to see every step; tap a finished step to see its note and chips. A Claude Agent
> chat shows Claude Code's own plan, or the work loop of your latest request.
>
> In a chat on the iPhone, what the agent does reads as it does on the desktop: each tool step is
> one quiet line (a mark, the command or file, a chevron when there is output), and adjacent steps
> with one purpose fold into one row that says the goal (*Read the project's guidance*, *Looked
> through the code*, *Ran the tests · 1 failed*) and opens to its steps; Android shows the same
> groups as cards. A step waiting for your approval, a question and a lone step stay on their own,
> and a group with a failed step starts open. Subagents are a
> group with one row per child and its model, and an armed watch shows what it watches, what wakes
> it and a live countdown (*≤ 42 min left*, *overdue*, *triggered*); the wake-up itself is a
> *Watch triggered* row, not a message from you. Only your own bubbles and an approval or question
> card keep an outline. The chat list is flat too: project groups with their active and done
> counts, a glyph beside each chat for what it is doing, and the computers in view as a pill above
> the list that opens the computer menu. A chat that needs you has a coloured bar down its left edge
> and the raised hand.
>
> Replies and your own messages on the iPhone render Markdown as the desktop does: nested lists
> mark each level differently (•, ◦, ▪ and 1., a., i.) with wrapped lines hanging under the text,
> task items are checkboxes, and tables are a native grid with a bold header that scrolls sideways
> inside its own frame. A table with more than 4 columns or 12 rows has **Expand**, which opens it
> full screen to zoom and scroll; touch and hold any table for **Copy as Markdown**, **Copy as
> text** (tab-separated, so it pastes into Numbers or Sheets as cells) and **Share**.
>
> The iPhone message box writes Markdown: what you type is what is sent, shown with light styling
> (bold looks bold with its `**` dimmed, headings larger, list markers tinted). While it has the
> keyboard, a formatting bar rides above the keyboard: bold, italic, strikethrough, inline
> code, link, heading, bulleted, numbered and task lists, indent and outdent, quote, code block and
> table. A single **Hide keyboard** button at its trailing edge dismisses the keyboard without
> sending or changing your draft. **Aa** hides or shows formatting, and the choice is kept. Return continues a list (the next
> number, an empty task box) and ends it on an empty item; inside a table the bar adds **+ Row** and
> **+ Column**, and Tab moves to the next cell. A normal paste stays plain text; after pasting rich
> text (from Safari, Notes, Mail or Docs) a chip offers **Use formatting** for a few seconds. Touch
> and hold for **Paste as Markdown** or **Paste as plain text**. Undo takes back any of it.
>
> A Mermaid diagram in a reply (or in your own message) draws inline on the iPhone, in the app's
> light or dark theme. Tap it for full screen, where you can zoom and pan, **Copy source**, **Share
> image**, **Save to Photos** or **Show source**. While a reply is still streaming the diagram shows
> as source and is drawn once its fence closes; one Mermaid can't read shows its source with
> Mermaid's error. The phone draws with its own bundled copy of Mermaid in a locked page that cannot
> reach the network, so diagram source never leaves the phone. `.mmd` and `.mermaid` files opened
> from **Files** draw the same way.
>
> Tables in a reply show as a grid (it scrolls sideways when wide). When the agent links a file it
> made on your computer (an HTML prototype, an image, a PDF, Markdown, text, JSON or CSV) or a
> preview server it started there (`http://localhost:5173`), the reply gets a card for it, with a
> picture of the page. Tapping the card or the link opens it full screen: a prototype runs and
> can be clicked through, an image zooms. The computer reads the file or the page and sends it to
> the phone through the end-to-end encrypted connection, so it works away from home too. It only
> sends what the agent linked in that chat (and, for a linked web page, the files in its folder),
> and the page can't reach the internet or anything else on your phone. Ordinary web links open in
> Safari.
> On Android it works the same way: the cards under the reply, the link in the text, the window
> with **Reload** and **⋮ → Copy path** (or **Copy address**) and **Share**; a PDF shows its pages,
> and ordinary web links open in the browser. An open preview stays open when you open or fold a
> folding phone.
>
> Each group opens with up to eight chats from the last two weeks (a chat that is working, needs
> you or is pinned always shows), then **Show N more**. Tap a group's name to fold it. The
> **view** button beside New chat arranges the list as the desktop's Agents panel does: **Group
> by** project, status, date or none; **Sort by** manual, last updated or name; **Show**
> previews, archived chats and empty groups; and **Reset to defaults**. Grouped by project,
> touch and hold a group's name to drag it to a new place, or use **Reorder groups…** in the same
> menu. The order is kept on the iPhone.
>
> Each time you come back to the app, the cat dissolves and the app fades in; the full opening
> animation plays when the app starts.
>
> Tapping a computer in **Computers** opens its page: the round trip the phone measures (with a
> sparkline), the model server and its loaded models, uptime, today's spend, the models of every
> enabled provider, the providers, the hardware (chip, memory, GPUs with temperatures, backends,
> free disk) and the connection. The computer sends this as one read, `machine:summary`, built
> without paths or addresses; an older computer says it cannot.
>
> A computer that has an icon shows it beside its name wherever the phone lists or switches
> computers. Set it from the computer's page, while connected: **Icon** offers None and the same 24
> icons as the desktop. It is saved on the computer, so every device shows the same one.
>
> The Android app's **Settings** also has a **Computers** row, which opens the list of paired
> computers (rename, switch, forget, pair another), and an **About** section with the installed
> version, the phone protocol on each side and the open-source licenses of the app and the
> libraries it ships.
>
> **Every computer stays connected** (Android): the app keeps a connection to every paired
> computer, not only the one you are using, so switching to another (in Computers, or **New chat →
> Run on**) is instant and needs no new connection. **Run on** shows whether each one is online.
> The chat list shows every computer's chats at once, and the chats on this phone: each row says
> where its chat runs, and **Group by → Computer** gives each computer its own group. Tap the
> pill at the top left (*Computers, 1 of 2 online*) and use **Show chats from** to see only one
> computer or this phone. Opening a chat on another computer switches to it.
>
> **Version check** (iPhone and Android): when the app and Nekko Agent on the computer speak
> different phone protocol versions, the side to update is named: on the iPhone, *update* beside
> the computer in the chat list's connection row and a line in **Settings → About**; on Android, a
> banner on the chat list and in Settings.
>
> **First run** (iPhone and Android): the first time the app opens it shows three steps: what it
> does, pairing, and, right after the first pairing, what notifications look like with **Allow
> notifications** or **Not now**. Permission to notify is never asked before a computer is paired.
> **Skip** on the first two steps ends it. On Android, **Not now** turns the kinds under **Settings →
> Connection → Notify me about** off; turn them on there later.
>
> **New chat defaults** (Android): **Settings → New chats** picks the computer the app connects to
> when it starts (default: the one used last) and, for each computer, the model New chat opens with
> (default: the computer's own default model). They are saved on the phone; the computer's settings
> don't change. If that model is no longer offered, New chat says so and uses the computer's default.
> **Share to Nekko** (Android): in any app's share menu, pick **Nekko Agent** to start a new chat
> with the shared text or link. You can edit it on the New chat screen; after you start the chat it
> waits in the message box and you send it yourself. Nekko never sends shared text on its own, and
> it is kept only in memory until then. Text and links only for now, up to 20,000 characters.
> **Customize** (iPhone): **Settings → Customize**, or **Customize…** in the chat list's view menu.
> **Theme** is a row to swipe, with **All themes** under it. **Tone** shows how each of the five
> sounds: swipe to one and it is set on the connected computer and for chats that run on this
> iPhone. The line under the sample reply says which of them it reaches; a computer on an older
> version keeps its own tone until it is updated. **Working steps** shows two sample chats that open
> and fold as you choose.
>
> **Customize** (Android): **Settings → Customize**, or **Customize…** at the bottom of the chat
> list's view menu. **Experience** has the **Theme** (swipe for more, with a light and dark switch for
> themes that have both), the **Tone** of replies (Default, Friendly, Professional, Concise or
> Explanatory, each with a sample answer), Simple or Advanced, and **Working steps**: Smart shows the
> steps of coding requests and folds other chats, or always show or fold them. A tone you pick is saved
> on the connected computer and for chats that run on this phone; the line under the sample says which.
> While the computer is not connected it changes only this phone's chats, and a computer on an older
> version says it needs an update. **Skills** lists your computer's skills: type `/name` in a chat to
> run one.
>
> **Vibration** (Android): while the app is open, the phone vibrates when the agent needs your
> approval (two pulses) or asks you a question (one long pulse). In **Settings → Vibration** you can
> also turn on a short tap when a reply finishes and three taps when it fails, or switch any of them
> off. It never vibrates in silent mode or Do Not Disturb, or while the app is in the background.
>
> **Your computer's settings from the phone** (Android): **Settings → On <computer>** changes three
> of the computer's own settings: the chat mode for new chats (Always ask, Ask when it matters or No restrictions; switching to
> No restrictions shows the No restrictions warning first), what a long-press on a chat does (Archive, which moves it to Archived, or
> Delete), and whether deleting asks first. They are saved on the computer, the same settings as in
> its Settings. A long-press on a chat in the list offers that action, plus **Pin** (or **Unpin**)
> and **Rename**; a pinned chat shows a pin beside its time.
>
> **A chat's own actions** (Android): **⋮** in a chat has **Chat mode** (this chat's Always ask, Ask when it matters
> or No restrictions; a chat without its own follows the computer's default; switching to a mode that asks less
> is confirmed with your fingerprint, face or screen lock, and No restrictions shows the No restrictions warning first), **Rename**,
> **Pin** / **Unpin** and **Complete**, each saved on the computer.
>
> **Turn on No restrictions?** (Android): before a chat, or the computer's default for new chats, switches to
> No restrictions, the phone explains that the agent will then run commands, edit files, fetch addresses and
> call tools without asking, and that a page, search result or tool output it reads can get your
> files or data sent out; your deny rules still block. **Keep asking** changes nothing; **Turn on
> No restrictions** goes ahead. **Don't warn me again** is kept on this phone only; **Settings → Security →
> Warn before No restrictions** turns the warning back on.
>
> **Always allow this tool** (Android): once a chat has read web pages, search results or a tool's
> output, the computer asks before every MCP tool call. On such an approval the chat's card offers
> **Always allow this tool** beside Allow and Deny: it allows this call and stops asking for that one
> tool in that chat, after your fingerprint, face or screen lock (and your security key or code
> when the computer asks for one). Other tools keep asking, a new chat starts with none allowed, and
> the chat never switches to No restrictions. The approval notification of an MCP tool offers it too:
> after you unlock the phone it opens the chat, and the card does the same, with the same confirmation.
> If you cancel the confirmation, nothing is allowed. Monitors still offer Allow and Deny only.
>
> **Write offline** (iPhone and Android): with no connection to your computer you can still write. What you
> type in a chat's message box, and in New chat, is kept on the phone, so leaving the screen or
> the phone closing the app loses nothing. **Send when online** puts a prompt in a queue on the
> phone, shown in the chat as **Waiting to send** (Edit, Delete, Send now); a new chat started
> offline waits under **Waiting to send** in the list. When the computer is back they go in order,
> and each prompt runs once even if the connection dropped mid-send: the computer recognises a
> prompt it already has by its id. If the computer refuses one (the chat was deleted, say), it comes
> back to the message box with the reason. Approvals and answers to questions are never queued;
> they need the computer to be reachable. The widget and the Watch show how many prompts are waiting.
> The drafts and the queue are encrypted on the phone until it is first unlocked, aren't backed up,
> and are deleted when you forget the computer. Sending prompts written offline needs this version
> of Nekko Agent on the computer.
>
> On Android, a new chat started offline uses your default model for that computer from **Settings
> → New chats** (the computer's models can't be listed offline), and prompts go while the app is
> open; the widget doesn't count them yet.
>
> **Read offline** (iPhone and Android): the phone keeps each computer's chat list
> and the last 20 chats you opened (up to 5 MB per computer; a very long chat keeps its
> newest messages). Opening the app or a chat shows them at once, and while the computer can't be
> reached they stay readable under **Saved list from 10:42** and **Updated last on 10:42**. When the
> computer answers, the live list and chat replace them in place. A saved chat can't be changed
> (model, tool policy, rename, complete) until the computer is back, but what you send waits as
> above. Photos are never kept, only how many a message had. Both are on unless you turn them off
> in **Settings → Offline** (Android: **Settings → Connection**); turning a switch off deletes what
> it kept. Like the drafts, the copies are encrypted until the phone is first unlocked, aren't
> backed up, and are deleted when you forget the computer or a chat is deleted on it.
>
> **Beyond the chat** (iPhone): the phone is a remote for the agent, not a second desktop.
> - **Message a running agent:** a message sent while a reply runs waits under **Queued** with Edit
>   and Remove, and the agent reads it at its next step. A message with photos or a skill, or one
>   for a Claude Code chat, runs when the reply ends. An edit only lands if that prompt hasn't
>   started yet; otherwise nothing changes.
> - **Don't wait:** **Interrupt and send now** stops the reply and starts that message at once. The chat notes where the reply was interrupted.
> - **Fork:** touch and hold a message. On your prompt, **Edit in a new chat** starts a new chat with
>   the conversation before it and the prompt in the message box; on a reply, **Fork from here**.
> - **Photos:** selected photos appear as thumbnails in the iPhone's message box and **New chat**, before you send. Tap one to inspect it full screen, or use its **Remove photo** button to remove just that photo. Sent photos stay visible in the message bubble; tap one to open the same viewer. It sharpens as the computer sends the photo at full size (a spinner shows while it loads). **⋯** saves it to Photos, copies it or shares it, and swiping up or down closes the viewer. **+ → Paste image** adds photos from the clipboard. Chats carry small previews; the viewer asks for one full-size photo at a time (`session:photo`). Older or unavailable photos may show a placeholder. Offline saved transcripts keep only photo counts.
> - **Photos on Android:** tap a photo in the message box, in a sent message or in an image chat's reply to open it full screen. Pinch or double-tap to zoom, swipe sideways for the next photo, and drag up or down to close. It sharpens when the computer sends the full photo. **⋮** offers **Save to Photos** (into *Pictures/Nekko*; on Android 9 the phone asks once for storage access), **Copy** and **Share**.
> - **Saved prompts:** the prompts you saved on the computer show in `/` and under **+**, run like skills.
> - **`/` after what you've typed:** typing `/` after some words (after a space or on a new line)
>   opens the same menu. Picking a skill keeps your words and adds the skill; picking a saved prompt
>   puts its text in place of the `/`.
> - **Search:** finds archived chats too, and shows every match in each group.
> - **On Android** the queue's Edit and Remove, the fork (touch and hold a message, then **Edit in a
>   new chat** or **Fork from here**), saved prompts in `/` and under **+**, and **Search chats** at
>   the top of the chat list work the same way, and **Settings → Automations** and **Settings → Usage
>   and limits** show the same things.
> - **Automations:** **Computers and settings → Automations** shows every computer, its
>   automations and the apps they use on one map. Tap one to see its steps, how it last went and
>   **Run now**. Ask in the message box to change it or make a new one, then press **Keep** or
>   **Turn on**. One that waits for your yes is at the top. Open it to see all of what it asks about, then
>   answer. The first time, your computer asks you to allow automation changes from that phone.
> - **Pull requests:** a chip shows the chat's pull request and its checks. **Commit these changes**,
>   **Open a PR** and **Fix the failing checks** send a prompt to the chat, so the agent does the git
>   work on your computer and asks you before anything that needs approval. Or do it yourself from
>   the phone (below).
> - **Git:** **More → Git** in a chat (or the pull request chip → **Git: status, commit, push**)
>   shows the chat folder's branch, how far it is ahead or behind, and its changed files, staged and
>   not, each with its diff. Swipe a file to stage or unstage it, or use **Stage all**. Type a commit
>   message or tap **Write message** to have your computer's model write one for what is staged (it
>   uses that model's tokens), then **Commit** and **Push** (a new branch is published to its remote
>   the first time). **History** lists commits with each one's message and files; **Branches**
>   switches branch or makes a new one; **Compare** shows what one branch has that another doesn't;
>   **Open a pull request** takes a title, a description, a base branch and Draft. A pull request's
>   **Checks, files and actions** lists its checks with links, its changed files, and **Approve**,
>   **Merge**, **Close** or **Reopen**. **Abort merge** shows while a merge stopped on a conflict.
>   Every one of these changes asks for Face ID or your passcode (once per 5 minutes) and shows in
>   the phone's *Activity* on the computer.
>   On Android, **⋮ → Git** in a chat has the same status, files and diffs, **Stage** / **Stage all**,
>   **Write message**, **Commit**, **Push**, **Abort merge**, **History**, **Branches** and
>   **Compare**, and **Open a pull request**; each change asks for your fingerprint, face or screen
>   lock (once per 5 minutes). A chat's pull request shows as a chip above the message box, with the
>   same sheet as on the iPhone: its checks, files, **Approve**, **Merge**, **Close** or **Reopen**,
>   and the prompts that ask the agent to commit, open a PR or fix failing checks.
>   **⋮ → Terminals** lists the chat's terminals and the agent's command log, starts a **New
>   terminal** in the chat's folder, and opens **SSH** to the hosts in your computer's
>   `~/.ssh/config`. A terminal shows its output in colour with a row of keys (esc, tab, ctrl, ^C,
>   the arrows, backspace, return, paste) and a line to type or dictate a command; it follows the
>   phone's size, also when you open or fold a folding phone. Opening asks for your fingerprint,
>   face or screen lock (once per 5 minutes); typing doesn't.
> - **Files:** **More → Files** in a chat opens that chat's folder (its worktree when the chat is
>   isolated); **Computers and settings → Files** lists the computer's saved folders. Tap through
>   folders, or search by file name. A file opens in monospace with line numbers (Markdown can be
>   shown formatted, images as pictures); a long file shows its first 256 KB with a note. **Edit**
>   a text file up to 256 KB and **Save**: Face ID or your passcode is asked (once per 5 minutes)
>   and the save shows in the phone's *Activity*. If the file changed on the computer after you
>   opened it, the phone says *Changed on the computer* and you choose **Reload** (your edits are
>   dropped) or **Save over it**; nothing is overwritten without that choice. Files that may hold
>   secrets are counted under the list, never shown.
>   On Android, **⋮ → Files** in a chat and **Settings → Files** work the same way: add a saved folder
>   by its full path on the computer, or touch and hold one to remove it (its files stay on disk);
>   saving, adding and removing ask for your fingerprint, face or screen lock (once per 5 minutes).
>   An open file or an unsaved edit stays open when you open or fold a folding phone.
> - **Logs:** **Computers and settings → Logs** lists the desktop app's log, the engine's log and
>   each chat's agent run log. A log opens at its newest lines; **Refresh** reads it again, and the
>   search field shows the matching lines with their line numbers. Read only, with secrets already
>   replaced by `[redacted]` on the computer.
>   On Android it is **Settings → Logs**, with the same list, newest lines, **Refresh** and search;
>   **Share** sends what the screen shows as text, with secrets removed again on the phone.
> - **Usage and limits:** what each provider plan has used and when it resets, and recent usage. Read only.
>   On the iPhone it is grouped by where the usage came from: an **All places** total, then one
>   section per paired computer (an offline one keeps the last numbers it gave and says so) and
>   **This iPhone** for chats that run on the phone. Within each, **Subscriptions** (each plan with
>   its limit bars, and the models that bill to it) come before **API** (pay-per-token models with
>   their estimated spend). This iPhone counts tokens only, from each provider's replies, and keeps
>   that count on the phone. Android shows the same, with **This phone** for its own chats; recent
>   days are folded under each place until you tap them.
>
> **All your chats, grouped like the desktop** (Android): the chat list shows every chat on the
> computer, archived ones included, in the same groups as the desktop's agent sidebar: **General**
> first, then one group per project folder. Groups start folded, as on the iPhone, with a count of
> their chats; tap a group's name to open it, and again to fold it. The phone remembers each group's
> choice, also after you leave the list or restart the app (it isn't synced to your computer).
> Grouped by status, the list uses the iPhone's groups (Needs input, Draft, Building, Verifying,
> Watching, Done), and a group with a chat running or watching shows the cat with a green dot in
> its heading. Search shows every match whatever is folded. Each group lists its
> active chats, then **Show archived (N)**, which opens the chats archived there (led by the archive glyph,
> newest first). Tap an archived chat to read it; its message box is replaced by **Restore**, and a
> long-press on it offers Restore or Delete. Archiving or restoring a chat on the computer shows up
> on the phone the next time the list refreshes: when a reply finishes, when you pull down, or when
> you come back to the app.
>
> **Photos and dictation** (Android): the **+** on the left of a chat's message box opens **Dictate**,
> **Photos and videos** (the phone's photo picker; Nekko only sees what you pick) and **Take
> photo** (the phone's camera app). Up to 4 photos go with the next message, shown as thumbnails
> inside the message box that you can remove. Adding or removing a photo saves the draft at once, so
> reopening the app brings back its text and photos. They are scaled to 1600 px and sent end-to-end
> encrypted to the computer, which hands them to the chat's model like a photo pasted on the desktop. A text-only model doesn't see them.
> The photos stay in the message's bubble on the phone too, as small previews the computer makes
> (the newest 40 photos in a chat, including ones attached on the computer); an older photo shows as
> a plain tile, and the full-size original stays on the computer.
>
> **Videos** (Android): pick up to 2 videos in the same picker. Each goes to the computer at once,
> with its progress in the message box, and is attached to the chat as a file; **Send** waits until it
> has arrived. A video larger than 50 MB is turned down on the phone before anything is sent. Videos
> need the computer connected: they never wait on the phone like a message does. Once attached, a
> video stays among the chat's attached files on the computer.
>
> **Dictation** (Android): tap **+ → Dictate** and speak as long as you like; tap ■ when you're done.
> At each pause the words said so far are turned into text and typed into the message box while you
> keep talking, and ■ adds the last ones. The words are for you to check and send. Say "Nekko, …" for a
> command instead of words: "Nekko, send", "Nekko, erase that", "Nekko, clear", "Nekko, open the docs
> chat" (the same commands as on the iPhone and the computer). Nothing is sent unless you say so. By default the speech is turned into text by **Nekko Voice on your computer** (Whisper,
> end-to-end encrypted, the audio never reaches anyone else); install and switch it on there under
> **Settings → Nekko Voice**. When the computer can't, the phone's own speech recognizer is used,
> which on many phones sends the audio to Google. **Settings → Dictation** on the phone lets you use
> only the computer, only the phone, or turn the microphone off.
>
> **Reply details** (iPhone and Android): under each finished reply a small line shows the model, the
> effort, the tokens read and written, the speed and how long the turn took, with a green check and
> **Done** when it ran to the end. On Android, tap the line for the breakdown (cache, writing time,
> model calls, how it ended); tap again to close it.
>
> **Skills** (Android): type `/` in a chat's message box, at the start or after a space at the end
> of what you've written, to see the skills on your computer: the built-in ones, those you
> installed from the Marketplace for Nekko Agent, and the ones Nekko Agent found in your Claude
> Code, Codex or Gemini skill folders. Pick one, add details if you like, and send. Text you typed
> before the `/` stays in the box and goes along as the skill's details. Nothing is copied to the phone: the list is read from the computer each
> time you open a chat, so a skill you install or remove there shows up on the phone right away,
> and the computer adds the skill's instructions itself, so they never leave it. `/goal` is not
> offered on the phone, and skills are installed and removed on the computer.
>
> **Long chats on the phone**: the phone gets the newest 300 messages of a chat, without the
> screenshots inside tool results and with long tool output shortened to 4,000 characters, so even
> a very long agent run opens in seconds. The chat says how many earlier messages, characters and
> images stayed on the computer; open it there for the full detail.
>
> The Android app is **locked by default**: every time you open it, or come back to it, it asks for
> your fingerprint, face or the phone's screen lock (PIN, pattern or password) before it shows
> anything. While it is locked nothing can be read or approved, and the recent-apps preview shows a
> plain cover instead of your chats. After a restart it doesn't connect to your computer until you unlock. Turn it off in
> **Settings → Security → App lock**; turning it off asks for the same check first. Screenshots and screen
> recording of the app work as usual, lock on or off; on Android 14 and later the screenshot toolbar
> some phones show afterwards (Samsung) no longer hides the app behind the cover. A phone with no screen lock can't be locked;
> Settings says so and links to the phone's security settings.
>
> The Android app **reconnects by itself** as soon as the phone changes network (Wi-Fi to mobile data,
> airplane mode off), instead of waiting out its retry delay. While a chat on your computer is running,
> **Settings → Connection → Stay connected while a chat runs** (on by default) keeps the app connected
> after you leave it, with a silent "Staying connected · 1 chat running on Mac" notification that goes
> away as soon as the reply is done. **Notify me about** (each on by default; Android 13+ asks for
> permission) has a switch for **Approvals and questions**, **Finished replies** and **Failed
> replies**, and sends that notification while you're out of the app. **Send a test notification**
> shows one at once. When an approval or a question is answered elsewhere (the desktop, another phone)
> or its run ends, its notification goes away by itself. Finished and failed replies share one
> notification: it names the chat while there is one, then counts them, and goes when you open the app. Notifications say what happened and in which chat, never the reply, the
> command or the question; with the app lock on they don't name the chat either, and tapping one opens
> the chat through the lock. Without push (not built yet), these only arrive while the phone is still
> connected. If Android restricts Nekko in the background, Settings says so and opens the app's
> system page.
>
> **In the car (Android Auto):** while the phone is on Android Auto, a finished reply is read aloud
> there: the chat's name and the first 200 or so characters of its reply, in plain words. Say
> **Reply** and dictate an answer; Android Auto reads it back and asks before sending it to that chat.
> It waits on the phone while the computer is offline, and goes only to a chat on the computer the
> phone is connected to. Off the car, notifications stay as above, without the reply. Approvals,
> Stop and the chat list aren't in the car on Android: Android Auto only takes Reply and Mark as read
> from an app like this.

The phone clients are native apps: SwiftUI in `apps/ios` and Kotlin/Jetpack Compose in
`apps/android`. They drive chats on your computer over the encrypted relay. The former
Expo app and its dedicated CI have been removed. This does not implement on-phone
inference or close the native apps' remaining feature and release gaps; see the
[native iOS spec](../spec/phone/native-ios-app.md) and
[native Android spec](../spec/phone/native-android-app.md).

**The native iPhone app** (`apps/ios`, SwiftUI) runs chats over the encrypted relay, and
adds what only iOS can: one **Live Activity** card for all your chats on the Lock Screen and in
the Dynamic Island (only ever one, tied to the active computer; while the app runs it covers every
chat the chat list shows). It says one thing: the chat that needs you, else a chat that just stopped
with an error, else what is working, else **All done**, and it leaves 15 minutes after the last chat
ended. For an approval, **Review** asks for Face ID, reads the command from your computer over the
encrypted connection and shows it on the card; only then can you **Allow** it. Long or risky ones open
in the app. **Settings → Live Activities** offers None, Minimal (counts only, no names), Standard and
Detailed. Updates while the app is closed need a relay with APNs set up. Separate notifications retain Allow /
Deny actions while the app is in the background (Allow asks you to unlock first); photo attachments;
and dictation (Whisper on your computer when Nekko Voice is installed, else the iPhone's own
speech recognition). Its pairing screen leads with Tailscale and shows whether Tailscale is on on
the iPhone. If a Tailscale relay can't be reached, the app says which side is the problem:
Tailscale is off on the phone, or the computer isn't answering. With the app lock on (Face ID or
passcode, on by default), notifications never show chat titles or commands, and the card starts
at Minimal, which shows no chat text.

On the phone, the pairing key and the derived encryption key live in the iOS Keychain / Android
Keystore. The app drops any provider API keys your computer sends with its settings and never
stores them.

A provider can be set up **from the iPhone** (on a computer's page, **Add a provider**): the key you
paste is sealed to that computer's own key before it leaves the phone, sent once over the encrypted
relay, tested and kept by the computer, and never written on the phone. The computer answers only
whether it worked and which models it can now use; it never sends a key back. Each provider's switch
on the same page turns it on or off on the computer. Both ask for Face ID or the passcode, like every
change from a phone. Subscriptions (ChatGPT) still sign in on the computer.
On Android it is **Settings → Providers**: the same list with a switch on each, and **Add a
provider**; both ask for your fingerprint, face or screen lock. The key field is a password field,
emptied as soon as the computer answers, and never kept across closing or folding the app.

Manage devices from the same card: **rename** them, **revoke** one instantly (it's kicked live and
denied from then on), or **Sign out all phones** (formerly *Rotate secret*) to cryptographically reset the room, which unpairs
everything at once. A revoked phone can come back only the way a new one does: choose **Pair a
device** on the computer and scan the new QR from the phone (the one-time code is the proof). Older
computers refused a revoked phone even then; on those, **Rotate secret** (its old name) first.

Remote access survives restarts: if it was enabled, the agent reconnects when Nekko Agent starts.

## What a paired phone can do

Your computer decides what a paired phone may ask for, whatever the phone app does: locking the
phone app is not the boundary, your computer is. A phone can use your chats and nothing that
changes how the computer itself is set up:

- **Allowed:** list, open, start, fork, archive and delete chats; send, queue, edit or remove
  queued, and stop messages; edit a message, which replaces it and everything after it; answer approvals and the agent's questions; pick a model from the
  computer's providers and a folder from its list; voice status and transcription; read a chat's
  pull requests, the computer's automations, its usage and plan limits, and run an automation now;
  the computer's hardware readings, the Model Server's loaded models and a chat's context size,
  and unload a model; load a model, unload them all, and choose how many stay loaded, when an idle
  one unloads and whether a chat may load one, while the Model Server lets connected devices choose
  model settings (each change confirmed with Face ID or the screen lock); a chat's run settings, including its memory, project rules, Privacy Shield,
  the skills and saved prompts it always runs, its orchestration mode, which MCP servers and connectors it uses,
  whether it may read your other chats, and which tools it may call (from the computer's list of tool names), each confirmed with Face ID
  or the screen lock (a phone sees only an MCP server's name and whether it is on, never its command or address);
  git in a chat's folder and its terminals and SSH (below); a chat's or saved folder's files and the computer's logs (below);
  making, changing, stopping and deleting automations, once you said yes to that phone on the computer (below; no phone screen for it yet);
  and a few settings (below).
- **Never allowed from a phone:** wiping data or resetting settings, remote access itself (pairing,
  revoking, rotating the secret), terminals not opened for a chat, files by a path on the computer or outside a chat's or
  saved folder, creating files, accepting or reverting changes,
  git outside a chat's own folder, restacking or linking stacked pull requests, copying an automation or
  setting its webhook secret, adding or removing folders, installing
  or removing voice models, connecting or disconnecting connectors, provider keys and sign-ins, MCP
  servers and hooks. Everything not on the allowed list is refused too, with an error that starts
  *Not allowed from a paired phone*.
- **Settings a phone may change:** the chat mode for new chats (Always ask, Ask when it matters or No restrictions), what the chat pane's top-right button does (Archive or Delete),
  whether deleting asks first, the tone your agents reply in (one of the five in Customize, by name), and voice on/off and its language. An update that touches any other
  setting is refused as a whole: nothing in it is applied.
- **Settings a phone can read:** only the theme and accents, the default and starred models, your
  saved prompts (name and text), whether automations are paused, and the settings above. API keys, tokens, provider details, folders, hooks, guardrails and your
  instructions never leave the computer this way (a phone gets the tone's name, and picking another changes only the tone); provider lists arrive as name and type only.
- **A chat's changes, read only, only if you allow it:** with *Let phones see changes* on (off
  unless you turn it on, in Remote access on the computer), a phone can see a diff of the files the
  agent changed in a chat. Your computer works out the diff and sends only that: short paths, a
  capped number of lines, and files that may hold secrets (`.env`, keys, `.ssh`, `.aws`) counted but
  never shown. A phone still can't accept or revert changes or read any other file.
- **Git in a chat's folder:** a phone names a chat, never a folder, and your computer runs git in
  that chat's checkout (its worktree when the chat is isolated); a folder's own id from a phone is
  refused. Reading (status, diffs, history, branches, compare, a pull request's checks and files)
  needs *Read*; staging, committing, a model-written message, pushing, switching branch, aborting a
  merge, opening a pull request and approving, merging, closing or reopening one need *Change* and a
  fresh signature. What reaches the phone is smaller than the desktop's view: at most 100 files,
  300 lines of each file's diff and 256 KB of diff per answer. Files that may hold secrets (`.env`,
  keys, `.ssh`, `.aws`) are listed, so a commit never carries one unseen, but their diff is never
  sent. Commits show the author's name, not their email; no path on the computer is sent. A
  pull request is named by its GitHub address only. Pushes never force, and commits never skip
  hooks or amend.
- **Files in a chat's or saved folder:** a phone names a chat or a saved folder, never a path on
  your computer. Paths are relative to that folder, and anything that leaves it (`..`, absolute
  paths, a link pointing outside) is refused. Listing, searching by name and opening a file need
  *Read*; saving needs *Change* and a fresh signature. A phone only saves over the version it
  opened (your computer checks the file's hash) and never creates a file. What reaches the phone is
  smaller than the desktop's view: at most 500 entries per folder, 100 search results, 256 KB of a
  file's text and images up to 2 MB; a save is at most 256 KB. Files that may hold secrets
  (`.env`, keys, `.ssh`, `.aws`, git credentials and `.git/config`) are refused before your computer
  even looks, and left out of listings and search results (counted, never named).
- **Logs, read only:** the desktop app's log, the engine's log and each chat's agent run log, with
  *Read*. A phone gets at most the last 256 KB of a log, or up to 500 matching lines of a search
  (each cut at 2,000 characters). API keys, tokens, passwords and other secret-looking values are
  replaced with `[redacted]` before a line leaves the computer, and a search only matches the
  redacted text.
- **Terminals and SSH in a chat:** a phone sees only terminals opened for a chat and the agent's
  command log (read only), never your other terminals, and only one chat's list at a time. Reading
  a terminal's last 64 KB and the SSH hosts needs *Read*; opening a terminal, starting a new one (in
  the chat's folder, with your default shell; a phone can't pick a folder or a shell), opening an SSH
  session, Ctrl-C and closing need *Change* and a fresh signature. Opening hands the phone a token
  for typing into that terminal only, so it doesn't ask for Face ID on every key: it ends when the
  phone leaves or disconnects, after 5 minutes without typing and after 30 minutes in any case, and
  your computer checks the phone's *Change* switch on every keystroke. Output goes only to the
  phones that opened that terminal, at most 32 KB every tenth of a second (a flood is cut short and
  the phone reads the end again). The desktop shows *Phone attached* on a terminal while a phone has
  it open. SSH hosts arrive as alias, host name and port (no user name); SSH runs on your computer
  with its own keys and config, and nothing about the keys reaches the phone. Running a command
  without typing it, renaming terminals and listing shells stay off.
- **Hardware, loaded models and context, read only:** CPU and GPU load, memory and temperatures
  arrive as numbers only (no CPU or GPU model names, processes, paths or device ids). The Model Server arrives as whether
  it is installed and running and, for each loaded model, its id, where it runs, its context size,
  memory and timing; never its folders, port, log or settings. A chat's context arrives as totals
  (tokens in use, the window, tokens per kind of source); never the files, memory or guideline
  text in it, and a phone can't attach a path to it. Reading these needs *Read*. Unloading a model
  needs *Change* but no signature, like stopping a run: it frees memory and the next reply that
  uses the model loads it again. Loading, downloading, deleting models and the Model Server's
  settings stay on the computer.
- **One chat's options:** a phone can change a chat's model, effort, title, pin and tags, archive it, and
  switch it between Always ask, Ask when it matters and No restrictions, always allow an MCP tool in it (**Always allow this
  tool** on an approval, iPhone), but not its tools, isolation or offline/incognito switches. Messages cannot attach files from the computer. Moving a chat (or the
  default for new chats) to a mode with fewer approvals, Always ask to Ask when it matters or anything to No restrictions, or
  always allowing an MCP tool, is confirmed on the phone like any other change: Face ID or the passcode on the iPhone, the
  fingerprint, face or screen lock on Android (the default for new chats, in **Settings → On
  <computer>**).

### What phones can do: Read and Change, per phone

Git, files, logs, terminals and SSH are on the iPhone now (above), and Git on Android; task boards are coming.
*Remote access → What phones can do* on the computer lists each paired phone with two switches:

- **Read:** see your chats and their messages, settings, models, automations, usage and limits,
  the hardware monitor, loaded models and a chat's context size, and look at files, git status and
  history, logs and boards.
- **Change:** send and queue prompts, stop a run, approve tools, answer questions, start, fork,
  delete and change chats, edit messages, change the phone-settable settings, run an automation, transcribe a voice
  prompt, unload a model; edit and save files, commit and push, branch and pull request actions, type in a
  terminal, edit boards, SSH.

Both are on for every phone, including phones paired before the switches existed. Turn one off and
your computer refuses those requests from that phone, whatever the phone app does: with Change off a
phone can watch but can't make the agent do anything, and with Read off it sees nothing. Every
request a phone can make is in one of the two; anything else is refused.

**File, git, terminal and SSH changes, and moving a chat to Ask when it matters or No restrictions, are confirmed on
the phone and checked by your computer.** (Sending a prompt or approving a tool needs only the Change
switch, so it doesn't ask for Face ID each time.) The first time a phone
makes a change, it creates a key in its Secure Enclave (on iPhone) that only Face ID, Touch ID or
the passcode can use, or in the Android Keystore (StrongBox where the phone has one) that only the
fingerprint, face or screen lock can use, and gives your computer the public half. Each change after that is signed
with the key, and your computer checks the signature before doing anything: a change with no
signature, a wrong one, one more than 5 minutes old, or one it has already seen is refused. One
Face ID (or fingerprint) covers 5 minutes, as for *Allow* from the Lock Screen; unlocking the phone
on its own doesn't count.

Your computer trusts the first key a phone gives it. A phone that later shows up with a different
key is refused until you remove it and pair it again. *Forget all computers* on the iPhone deletes
its key too; on Android, forgetting the last paired computer does.

**Making and changing automations needs one more yes, on the computer.** An automation keeps running after
the phone is gone, and it can run commands and use your connected accounts. So the first time a phone tries to
make, change, stop or delete one, your computer asks you, once for that phone. *Remote access → What phones
can do* shows who allowed it and when, with **Take back**. Turning an automation off or pausing it never waits
for this. The phone apps don't have the screens for it yet; the computer is ready for them.

**Activity.** *Activity* under each phone lists every change it made or tried, prompts and approvals
included, newest first, with why one was refused (Change off, no fresh Face ID or passcode, a changed
key). Your computer keeps the newest 200 per phone; rotating the secret clears them.

**Older phone apps.** A phone app too old to check your computer can't connect. It is told to
update.

**Revoke** a phone to stop all of it at once. Whatever the switches say, a phone can never reach
provider keys or other credentials, remote access itself (pairing more devices, revoking,
rotating), wiping data or resetting settings, or the computer's own sign-in windows, dialogs,
updater and shell.

### Where the logs live

The logs a phone reads are files you can open yourself: `logs/app.log` and `logs/nekkod.log` in the data folder
(`~/.nekko/nekko-agent` unless you moved it). Each is rotated at 5 MB, and the last three old copies are kept
(`app.log.1` to `app.log.3`). Windows' engine log holds only start-up lines and crashes for now.

## Security model, honestly stated

| Threat | Defense |
|---|---|
| Relay operator reads your traffic | E2E encryption: every connection has its own key, from a key exchange the relay can't take part in, and it sees only ciphertext and a room credential (decisions 0036, 0041), apart from the Lock Screen status described below |
| Someone records your traffic and steals a key later | Each connection's key is made for that connection and thrown away with it, so a recording stays closed even with every long-term key |
| Something poses as your computer | Your computer signs every connection with its host key, which your phone pinned from the pairing link. A phone sends nothing, pairing code included, to anything that can't, even if it holds the pairing secret (decision 0041) |
| Stranger connects to your room | Needs the room credential derived from the pairing secret (128-bit) for transport auth, then a live pairing code, or the private key of a device that enrolled (every HELLO is signed with it, for that connection alone) |
| Someone copies the pairing secret off a phone | Not enough to connect as that phone, to pose as your computer, or to read anyone's traffic: each phone signs with its own device key (Secure Enclave on iPhone, Android Keystore), which never leaves it, and the secret opens no connection's frames |
| Leaked/stale pairing link | The one-time code is single-use and expires in 10 min; the link is scrubbed from the phone's URL/history after pairing |
| Lost/stolen phone | The Android app asks for the phone's fingerprint, face or screen lock every time it opens. Revoke the phone in Settings: kicked immediately, denied afterward, push token dropped |
| Revoked device replays old creds | The agent refuses its handshake and sends it nothing. It can't read other devices' traffic or pose as your computer. It gets back in only with a fresh one-time pairing code from the computer's owner |
| Revoked device kept the pairing secret | That still gets it onto the relay, where it can't read or forge anything sealed or register for your notifications. On a relay that lets it connect as the computer too, it can knock your computer offline while it stays, and send content-free notifications or Live Activity text to your phones. **Sign out all phones** shuts it out of the room for good, and every device pairs again |
| Someone sends a fake "you were removed" | Nothing unsealed ends a device's link. A close from the relay only makes it retry, and a real removal arrives sealed on the next connection |
| Malicious relay withholding/reordering | Availability only; it still can't read or forge frames (AES-GCM auth) |
| Phone asks for something dangerous | Your computer only serves the phone allowlist above (no wipe, settings reset, remote-access changes, terminals outside a chat, file writes); tool calls run on your machine under your guardrails/sandbox and chat mode |
| Someone records the relay's traffic and plays it back | Every connection starts with a fresh random challenge from your computer that the phone's sealed hello must answer, once; every request after it carries that challenge and a number that only goes up. A replayed hello or request is dropped and never runs. (Phone apps from before this are accepted for one release, see *Older phone apps*.) |
| Someone else picks up the phone, or the relay replays a request, to make a change | Each change must be signed by the phone's Secure Enclave key, which needs Face ID or the passcode (one check lasts 5 minutes); your computer checks the signature, its age and that it was not used before, and logs every attempt in the phone's activity |

### What the relay does see

Connection metadata (IPs, timing, frame sizes), the room code, and, if you enable push, device push
tokens plus the content-free fact "a run finished". If you turn on the iPhone's Live Activity, the
short status it shows (chat titles, the current step and, at Detailed, reply lines, at the level you
choose) is the exception: ActivityKit draws only what the push holds, so that text goes through the
relay and Apple's push service (APNs) as plain text. A step never shows what a call waiting on your approval
would send (only what it does: "fetch url", "Run"), and a step whose detail holds a key, card, ID
number, email address or phone number shows only what it does. Lock Screen notifications on both phones also
pass through Apple's and Google's push services, with generic text. The relay keeps all of this in
memory only. Everything else (chats, commands, files, model output) is end-to-end encrypted, which is
why relayed local-model use is zero-data-retention for content.

## Choosing a relay

How the Android and iOS apps each handle the connection (URL rules, pairing, reconnects, push, background) is compared in [phone-connection.md](phone-connection.md).

### Nekko Cloud (the managed relay): `wss://nekko-agent-relay.fly.dev`

**Not running right now:** the Fly app is gone and its name no longer resolves, so the desktop shows Nekko Cloud as *Coming soon*. A computer still set to it shows a warning with a **Change** button, and a phone paired through it says it can't find the address instead of "Connecting…". Use Tailscale until it is back.

The app calls this **Nekko Cloud** and never shows the URL. Self-hosting stays free forever.

**Nekko Cloud Relay is part of Nekko Cloud Pro and Team** (in progress, behind a switch until launch; [the spec](../spec/platform/nekko-cloud-relay.md)):

- Sign in to Nekko Cloud on the computer. On Pro or Team, **Nekko Cloud Relay** is ticked for you under *Phones connect through* while remote access is on (untick it and it stays off); on Free the row offers **Upgrade to Pro**.
- Tick both **Tailscale** and **Nekko Cloud Relay** and the computer is reachable both ways at once: phones with Tailscale go direct, phones without it (or away from it) come in through the relay. Untick Tailscale to use the relay alone.
- With both ticked, **Pair a device** shows which ways the next device may use, and each paired device has its own **Connects through** ticks (Tailscale, Nekko Cloud Relay, at least one). The computer enforces them: a phone allowed only Tailscale is turned away if it tries the relay.
- On the phone, each computer's page has **Connect through** with the same two ticks. A phone signed in to the same Nekko Cloud account learns every way the computer is reachable from your account, so it needs no fresh code; a phone that isn't signed in has only the ways its pairing code carried.
- Everything stays end-to-end encrypted. The relay checks a short-lived ticket your computer gets from Nekko Cloud, so it knows your plan, not who you are.
- Signed-in computers on Pro also tell each other through the relay when they come online and when they've synced something, so another computer pulls new chats at once instead of within the minute.

### Private relay over Tailscale (free, no account, nothing hosted)

If your phone and computer are both on a [Tailscale](https://tailscale.com) network, you do not
need a hosted relay at all: run the relay **on the computer** and bind it to the computer's
Tailscale address. Only devices on your tailnet can reach it, Tailscale encrypts the hop
(WireGuard), and the app's end-to-end layer still sits on top. This is how free remote-desktop
tools such as Moonlight stay free: nothing runs in the cloud, the two ends find each other over a
network you already own.

**In the desktop app:** Settings → Remote access → tick **Tailscale** under *Phones connect through*. The app finds this computer's Tailscale address (any interface in `100.64.0.0/10`), starts the
bundled relay bound to that address only, and turns remote access on through it. Phones dial the MagicDNS name
(for example `ws://gomi.tailfd6474.ts.net:4400`) when the Tailscale CLI reports one, else the
`100.x.y.z` address. Then **Pair a device** and scan the QR from the phone with Tailscale switched
on. Without Tailscale on this computer the row links to Tailscale and can't be ticked.

- **It stays on:** once started it comes back with the app.
- **It waits for Tailscale:** with Tailscale off it binds nowhere and waits, and starts when
  Tailscale connects.
- **It follows address changes:** it moves when the tailnet address changes.
- **It says why it isn't running:** for example Tailscale off, or the port (4400) already in use.
- **It is on your Wi-Fi too:** next to the tailnet address it listens on this computer's private
  LAN addresses (192.168.x.x, 10.x.x.x, 172.16.x.x to 172.31.x.x; never the internet, and not the
  virtual adapters of WSL, Hyper-V, Docker or VMs). Pairing
  codes then carry both routes, and the iPhone app uses the LAN when it is on the same Wi-Fi and
  moves to Tailscale by itself when it leaves, coming back once the LAN answers steadily again.
  The Android app keeps the LAN route but doesn't use it yet (Android allows unencrypted `ws://`
  only to Tailscale names); it moves between the other routes the same way.
  Switch **Also on this Wi-Fi** off to keep the relay on the tailnet only; pair the phone again
  after changing it. Phones paired before this keep the one route until they scan a new code.
- **An asleep computer shows as offline at once** (iPhone and Android): when the pairing code
  carries Nekko Cloud Relay too, the phone asks that relay whether the computer is connected
  while it tries the computer's own addresses. If the relay says no, the phone shows the computer
  as offline straight away, opens chats from their saved copy without waiting, and waits on the
  relay, which tells it the moment the computer is back. A LAN or Tailscale connection that
  already opened is kept, since the computer can be on your Wi-Fi while its internet is down.

**After pairing over Tailscale** (iPhone and Android), the phone shows **Set up Tailscale**: is
Tailscale on on this phone (with **Open Tailscale**), does the computer answer, and how to keep it
working away from home. That last step is VPN On Demand in Tailscale on the iPhone, and Tailscale's
**Always-on VPN** in Android's VPN settings (**Open VPN settings**); Android doesn't tell apps which
VPN is always on, so the phone can't tick that one. The first two steps tick themselves as they
come true. Open the guide again from **Settings → Connection** (Android: **Tailscale setup guide**).

On the iPhone, **Settings → Connection** shows the route in use (on Android, **Settings →
Connection status**, with the other routes). **Check routes** (iPhone and Android) looks up,
connects to and says hello on each route with timings, and **Share diagnostics** shares those
results and the connection log as text, without rooms, keys, codes or messages.

It runs as its own process (`out/main/relay.js`, under the app's own runtime) and exits with the
app. It has no push keys, so phones get no "finished" notifications through it; the in-app
connection and Live Activities while the app is open work as usual.

**Headless or without the desktop app**, the scripts do the same by hand:

```bash
npm run relay:tailscale        # Windows (PowerShell); or scripts/private-relay.sh on macOS/Linux
```

The script prints the URL to paste into **Settings → Remote access → Use your own relay**. Either way the relay only
listens on the Tailscale interface, so agent enrollment without an access token
(`NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1` in the script) is safe here; never use that flag on a public
bind.

The computer refuses a plain `ws://` relay on the open internet, whether you press Connect or start
a headless agent with `NEKKO_RELAY_URL`. It uses the same rule as the phones, below.

Plain `ws://` is fine on a tailnet: the transport is already encrypted end to end by WireGuard, and
the app's own end-to-end encryption sits on top. The Expo iOS app ships with Expo's default App
Transport Security (arbitrary loads allowed). **The native iPhone app allows plain `ws://` only toward
private networks**: Tailscale (`*.ts.net` names and `100.x.y.z` addresses) and your local network.
It refuses a `ws://` link to anything on the open internet before dialing; use `wss://` there. **The Android app allows plain `ws://` only to Tailscale
MagicDNS names (`*.ts.net`)**, so use the name the script prints (`ws://gomi.tailfd6474.ts.net:4400`),
not the `100.x.y.z` address: Android can't allow an IP range, and blocks the bare address. If you
use an address the phone can't reach (a bare Tailscale IP, `localhost`, or any other plain `ws://`
host), the Android app says so on its pairing screen and in the chat list instead of spinning on
"Connecting…". If you prefer `wss://`, enable **HTTPS certificates** in the tailnet's DNS settings
and either put `tailscale serve --bg 4400` in front (needs Serve enabled once per tailnet) or
terminate TLS with `tailscale cert` on your own proxy.

Trade-offs: the computer must be awake and Tailscale running; push notifications need APNs/FCM
keys on this relay like any other; Tailscale's free plan covers up to 100 devices and 3 users.

### Self-host (free forever, one command)

The relay is a tiny stateless Node service; anything that runs a container can host it.

**Docker**

```bash
docker run -d --name nekko-agent-relay -p 4400:4400 --restart unless-stopped \
  -e NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1 \
  ghcr.io/nekko-labs/nekko-agent-relay:latest
```

**Docker Compose**

```yaml
services:
  nekko-agent-relay:
    image: ghcr.io/nekko-labs/nekko-agent-relay:latest
    ports: ["4400:4400"]
    environment:
      NEKKO_RELAY_ALLOW_UNAUTHENTICATED: "1"
    restart: unless-stopped
```

**Coolify** (recommended if you already run one): add a new service → Docker image
`ghcr.io/nekko-labs/nekko-agent-relay:latest`, expose port 4400, attach a domain, and let Coolify's
proxy terminate TLS. Point Nekko Agent at `wss://relay.your-domain.com`.

**Fly.io**: `fly deploy -c apps/relay-server/fly.toml` from a repo checkout. Run **one machine**
(`fly scale count 1`), or several that share a secret: see
[Several machines](../apps/relay-server/README.md#several-machines).

Put any self-hosted relay behind TLS (`wss://`) for internet use; the E2E layer protects content
regardless, but TLS also protects the transport-auth query string. Then paste the URL into
**Settings → Remote access → Use your own relay**.

Environment knobs:

| Env | Meaning |
|---|---|
| `NEKKO_RELAY_PORT` / `NEKKO_RELAY_HOST` | Bind (default `0.0.0.0:4400`) |
| `APNS_KEY_P8` / `APNS_KEY_ID` / `APNS_TEAM_ID` | Enable iOS push |
| `FCM_SERVICE_ACCOUNT` | Enable Android push (service-account JSON) |
| `NEKKO_RELAY_AUTHZ_URL` | Gate agent enrollment on a Nekko Cloud account (managed hosting) |
| `NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1` | Explicitly allow unauthenticated agent enrollment for trusted/private deployments; otherwise agent enrollment is disabled when no authz URL is configured |

The relay validates device IDs as UUIDs and push tokens as non-empty platform
tokens. A connected device cannot replace another connection's push token for
the same device ID. Keep the relay behind TLS (`wss://`) and do not enable the
unauthenticated mode on a public endpoint.

## Headless agents

A machine without a screen (server, homelab box) can expose itself with the relay-agent mode:

```bash
NEKKO_RELAY_URL=wss://your-relay NEKKO_ROOM=myroom NEKKO_PAIR_KEY=<secret> npx nekko-agent
```

It prints a one-time pairing code (10 minutes) at boot and keeps the same persistent device
registry as the desktop app.

### Chat status on the phone

Chat status follows desktop: a rocket (or Working/Running badge) means working,
and a question mark or Needs you badge means the agent needs your input.
A quiet gray checkmark means **Done**: no active work and no armed watcher.
**Zz · Idle** means no active work, but a watcher is armed to wake the chat later.
Triggered, cancelled and failed watches no longer keep a chat idle. Done does not
archive the chat; you can still continue it. An older computer that does not send
watch counts treats inactive chats as Done until it is updated.

On native iOS, a clock means a prompt is waiting to send. Running work, input
requests and waiting prompts take priority over the inactive status.

Nekko sits at the top center of the iOS Chats screen, outside the toolbar chips. Tap the
pixel cat for a brief greeting. This is a local animation, not a message to an
agent. The mascot respects Reduce Motion and pauses its animation in the
background.

### Card details

View options → Card details lets you independently hide model, context window, PRs and update time on iOS and Android. Choices persist on the phone. Empty groups default off; explicit saved choices are preserved. Context uses reported summary counts and never invents an unknown window size. iOS groups are separator-free and use desktop-style chevrons, activity motifs and count capsules.

### Seasonal phone decorations

Choose **Winter** in either native phone app's theme picker for gentle snowflakes and Nekko's cat-ear beanie. **Spooky** gives the chat mascot a wizard hat. Matching your computer also follows its seasonal preset. Switching to another theme removes the decorations. Snow stays still when the phone's Reduce Motion / Remove animations setting is on, and pauses when the app is inactive. The decorations do not change the mascot's greeting or Refresh actions. Winter launcher icons remain planned separately. Native visual verification is pending for this implementation.
