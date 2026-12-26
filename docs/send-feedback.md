# Send feedback

Every Nekko Agent app has a **Send feedback** button. It opens a sheet with three ways to reach Nekko Labs. Use whichever is easiest.

| Where | How to open it |
| --- | --- |
| Desktop, Local Web UI, Docker | The speech-bubble button under Settings in the left rail, **Send feedback** in the command palette (⌘K / Ctrl+K), Help → Send Feedback… on macOS, or Send feedback… in the tray menu |
| iPhone and iPad | **Send feedback** in the computer menu on the Chats screen, or Settings → About → Send feedback |
| Android | Settings → Feedback → Send feedback |

## 1. Quick note

On desktop, the Local Web UI and Docker, start by choosing **Good** or **Needs improvement**. The form then opens up:

- **Summary**: one line, up to 120 characters.
- **Description**: what happened, or what you'd like. The summary and description share a limit of 4,000 characters, and the count under the description shows how much you've used.
- **Include app info**: for Needs improvement only.
- **Name and email** (optional): if you gave them in setup or **Settings > About you**, they are already filled in; change or clear either one for this note. Leave both blank to stay anonymous. We don’t spam: these details accompany this note only, for feedback follow-up, and never sign you up for a mailing list. They share the 4,000-character total.
- **Include my name and email**: a switch beside **Send**, on by default, that appears whenever a name or email is filled in. Switch it off to send this note without them; they stay in the form but are left out of the note and the character count.

Press **Send**, or Ctrl+Enter (⌘+Enter on a Mac). If you close the sheet with something written, it asks before throwing it away. If sending fails, what you wrote stays there so you can try again.

You can also email us at feedback@nekkoagent.com. The sheet shows the address once you've made a choice, under **Other ways** for **Needs improvement**. Hover over it to copy it.

On iPhone, iPad and Android, the quick note is one text box of up to 4,000 characters with a **Send** button.

The note goes straight to Nekko Labs through Nekko Cloud. You don't need an account, and nobody is signed in for it, even if you are signed in to Nekko Cloud.

**Include app info** is off by default. Switch it on to add the app, version, OS and its version, and CPU type, so we can reproduce what you saw. The sheet shows those values before you send.

Your name and email are included only when they are in the form and **Include my name and email** is on. The note never automatically carries an account or device id, the device's name or model, your language, IP address, chats or files. Nekko Cloud doesn't log the request, and it stores the note with only the day it arrived.

The sheet doesn't take screenshots for now. Describe what you saw in words, or open a GitHub issue, where you can attach images. Without an email we cannot reply privately. You can leave an optional email on desktop or open a GitHub issue to follow along publicly.

## 2. Copy for an agent

On desktop, the Local Web UI and Docker, this is under **Other ways** in the sheet, which appears when you choose **Needs improvement**.

**Copy prompt** puts a ready-made prompt on your clipboard. Paste it into the coding agent you already use: Claude Code, Codex, or a Nekko agent. The prompt tells the agent to:

- ask what happened and what you expected (or what you'd like),
- look through the [existing issues](https://github.com/nekko-labs/nekko-agent/issues) for a duplicate,
- draft a title and description and show them to you,
- file the issue on `nekko-labs/nekko-agent` only after you approve it,
- leave out anything personal: names, emails, file paths, keys and chat contents.

The sheet shows the full prompt before you copy it. Its last line names the app version, OS and CPU type, for example `App: Nekko Agent 1.4.0 (desktop, macOS 15.1, aarch64)`.

## 3. GitHub issues

**Create issue** (under **Other ways** on desktop, the Local Web UI and Docker, after choosing **Needs improvement**) or **Open GitHub** on the phone apps opens the [bug report and feature request forms](https://github.com/nekko-labs/nekko-agent/issues/new/choose). Issues are public, and you can follow along and get replies there.

## Like this feature?

Some features have a quiet **Like this feature?** in their bottom-right corner, such as each tab of Next up. Pick a thumb, tick what fits (such as Easy to use or Looks nice), and add a note if you like. **Send** sends it to the Nekko team as a quick note, marked with the feature it is about; **Close** keeps just your thumb. Once you've sent feedback on a feature, its **Like this feature?** goes away.

Send also counts your thumb and the boxes you ticked in usage reports, never your note. If usage reports are off, a small line above Send says that sending turns them on; **Close** never does. You can turn them off again in Settings > Help improve Nekko Agent.

## Request a connector

At the bottom of the Connectors page, **Don't see yours?** asks for a new one. **Ask an agent to help** (recommended) opens a chat where an agent asks what you need and looks the service up, then writes the request for you. Paste it into **Fill in a form** and press **Send request**.

## Contributing

Nekko Agent is open source. The sheet links to the [contributing guide](https://github.com/nekko-labs/nekko-agent/blob/main/CONTRIBUTING.md) if you'd like to help build it.

## Support with a GitHub star

Choose **Good → Give us a GitHub star!**, or open **Settings → Account → Help out the Nekko team → Support by starring the project on GitHub**. Once you have starred it, both read **Thanks for the Star!**. The same settings group also holds **Help improve Nekko Agent**; that usage-report opt-in remains independent and off unless you enable it.

With GitHub connected in Connectors, Nekko checks which account is connected and whether it already stars the project. **Give a star** adds it through GitHub’s API only after your click. Starring is public. A confirmed star stays visibly selected with a happy Nekko; your first newly confirmed star gets one short thank-you animation (disabled for reduced motion). An existing star is thanked without replaying the animation.

Without a connected account or suitable token permissions, **Open GitHub** lets you star there instead. **Check status** rechecks the connected account, including after starring in your browser. Merely opening GitHub does not mark the project starred. A verified change from not-starred to starred on the same account also gets the first-star thank-you. Native iOS and Android sheets do not yet offer these new controls.

### The ask in a chat

Nekko asks for a star at most twice: under the reply to your 10th prompt, and under the reply to your 50th. The card has **Star on GitHub** (or **Star as @you** when GitHub is connected), **Not now** and **Don’t ask again**. It never covers the chat, and nothing is starred without your click.

- Sending another prompt without choosing counts as **Not now**.
- Starring, **Don’t ask again**, or a star GitHub already shows for your connected account end it for good.
- Only prompts sent from that window or browser count, and the count stays there: it is not synced and never sent anywhere.
- On Android the same card shows in the chat, under the reply to the 10th and 50th prompt sent from the phone. **Star on GitHub** opens the repository in your browser (there is no in-app star on the phone), and the count stays on that phone.

On iPhone and iPad the same card appears under the reply in the chat, after the 10th and 50th prompt sent from that device. **Star on GitHub** opens the project in your browser, where starring is one tap, and ends the asks; the app does not sign in to GitHub for this. The count stays on that iPhone or iPad.
