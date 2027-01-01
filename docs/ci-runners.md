# CI runners on your Mac

Run your GitHub Actions jobs on this Mac. Each job gets its own throwaway macOS VM that is
deleted when the job ends, and your own work comes first: by default the runner only takes jobs
while you are away and the Mac is plugged in.

## Check resource use in Running

Open **Running** and expand **CI runners** just below **Agents** to see what each
VM is doing and how much memory and CPU the runner processes use. Click a job or
VM status to open the CI runners page. The section hides when there’s no activity.

## Watch runners from Automations

The **Automations** panel on the Agent board shows your connected CI runners even
when no chat automations are scheduled, in a short form: each runner's name, state,
settings gear and switch, then only what is happening now, as one flat list: a running job (with its step
and progress bar), a queued job, a VM starting, being saved or being deleted. A VM ready for a job is a
count beside the state ("Running · 1 idle"), not a row. A queued job always shows **Start now**
and **Skip**, since it is a decision waiting on you. A running job's actions (Cancel/Re-run,
**Live log**) appear when you hover or Tab to the row, and take no width
until then. The gear is always visible, just left of the switch. A waiting runner shows the asleep icon: hover it or Tab to it to read all the reasons. **No pending jobs** means nothing is queued or running; it doesn’t erase completed history. **Completed · N jobs** opens the jobs that ended; each
one opens to its steps, job log and VM log. A runner error ends with **Open settings**. Cancel and restart still ask for
confirmation because they affect the workflow run on GitHub. Hover the runner's name for its
scope, label, mode and keep-awake setting.

Idle slots, VM names, the Queued/In progress group labels and the Mac's facts (VM size, power,
network, today's jobs) stay on the CI runners page.

On the Automations map, the runner is the line **CI jobs for ...**. Open it and press a step to see
which repositories it listens to, the GitHub `runs-on` labels or GitLab `tags` for each enabled
guest OS, what waits and runs now, and the last jobs. The syntax follows the configured provider
even when the runner is idle.

Choose **View CI runners**, or **CI runners** at the top of Automations, to open their page, where you
can also connect GitHub and set up this Mac. With no connected runners the panel
shows a short setup hint. Runners are hidden when the connected service does not
support them; a temporary service failure shows an error and retries.

## See your other Macs

With a Nekko Cloud Pro or Enterprise plan, share a Mac with your organization in
**Settings > Account > Fleet** (the switch is off until you turn it on). Every
member then sees, under that Mac in **Computers**, one line per runner while it is online:
"CI runner nekko-cloud-mac: running a job (1 of 2 VMs)", "ready", "waiting", "off" or "needs
attention". Only the label, the state and the VM counts are shared, sealed so Nekko Cloud
cannot read them; repos, jobs and why a runner waits stay on the Mac. One Mac needs none of this.

On your iPhone or Android phone, the same lines appear under **CI runners** on the page of the
computer you are connected to, read through that computer.

Your desktop also tells you when another Mac in your organizations goes offline with a job
running (GitHub reports that job as failed) or when one of its runners stops with an error.
Turn these off with the other desktop notifications in Settings.

Your phone hears about the same two things through the computer it is paired with. On the
iPhone, Nekko Cloud's relay pushes "CI runner alert: A Mac in your organization needs a look",
without the Mac's name, because the relay cannot read what your computers say. While the app
is still connected in the background, the iPhone and Android phones show the full words
instead. Several of your Macs may send the same alert; the phone shows it once. Tap it to open
the computer's page, where its **CI runners** are. Turn it off with **CI runners** under
**Settings > Notify me about** (iPhone) or **Settings > Connection > Notify me about** (Android).

## What it does

Nekko Agent registers this Mac as a GitHub Actions **self-hosted runner** for one repo or one
org. When a job asks for it, Nekko clones a VM from your image, starts the job inside it with a
one-time runner config from GitHub, and deletes the VM afterward. The job cannot see your files,
your home network or your other devices: its only way out is a private network that reaches the
internet and nothing on your LAN.

This is not the [Local CI runner](git-runner.md) workflow template. That one runs your build
directly on the machine and reports a commit status; this one picks up real `runs-on:` jobs from
the GitHub Actions queue, each in its own VM.

You find it in **Automations > CI runners**, in the menu at the top left of the page. In Simple
mode that entry appears once this Mac is a runner; before that, switch to Advanced or use **View
CI runners** on the Automations panel.

## Why run jobs on your Mac

- **Faster.** On an M5 Max MacBook Pro, our iOS CI job took a median 40 minutes in a VM against
  59 minutes on GitHub's hosted Macs, with simulator tests 2x and app builds 4.6x faster. On a 2021
  M1 Max it took 39 minutes against 65 the same day. Numbers, runs and caveats:
  [CI runner performance](ci-runner-performance.md).
- **No hosted macOS minutes.** Jobs on your own Mac don't use GitHub's hosted macOS minutes, the
  most expensive kind.
- **Your work comes first.** By default it takes jobs only while you are away and the Mac is plugged
  in, and it waits on untrusted networks or under memory pressure (see
  [why a runner is waiting](#why-a-runner-is-waiting)).
- **Nothing reaches your Mac.** Each job runs in its own VM that is deleted afterward, with no way
  onto your LAN.

**What is not verified yet.** Connecting GitHub with clicks works on real GitHub, and real GitHub
jobs have run end to end in a VM built by **Set up this Mac** (Native iOS on this repo, 2026-11-03,
passing). The rule that keeps job traffic off a VPN has not yet been checked against a real tunnel,
and no packaged release has the setup screens yet; both are part of the pilot (T214).

## Before you start

- **An Apple silicon Mac.** **Automations > CI runners** lists what this computer can run:
  macOS, Linux and Windows, each available or greyed with the reason. A Mac with Apple silicon
  runs macOS and Linux jobs. On another computer macOS reads "Needs a Mac with Apple silicon",
  and the page points you to Nekko Agent on your Mac. Windows and Linux jobs on a Windows PC
  are coming ([#2553](https://github.com/nekko-labs/nekko-agent/issues/2553)). A Mac that
  cannot run VMs shows "VM support unavailable" on the runner card.
- **A VM image.** Jobs run in clones of a macOS image stored in Nekko's data folder. On macOS 27
  Nekko [builds it](#set-up-this-mac) from Apple's restore image; on macOS 26 you
  [bring your own](ci-runners-image.md). Until an image exists, the runner card offers **Set up this Mac**.
- **A build with VM support.** The `nekko-vm` helper needs Apple's virtualization entitlement.
  Development builds sign it themselves, and packaged builds sign it with its own entitlement
  (see [signing](signing.md#the-vm-helpers-entitlement)).

## Connect GitHub

The runner talks to GitHub as a GitHub App you own, so its access is limited to what you grant and
you can revoke it at any time. Nekko creates the app for you with two clicks on GitHub. Nothing is
copied or pasted.

In **Automations > CI runners**, choose **Connect GitHub**:

1. **Where do your repos live?** Nekko checks GitHub first. When `gh` is signed in, pick your
   account or an org from the list. Without it, Nekko goes straight to GitHub for your own
   account with nothing to type; for an org, choose **Cancel**, then **For an org, type its name**.
2. **Create.** Your browser opens GitHub with everything filled in. Click **Create**. If GitHub
   asks you to sign in first, it may then show an empty form: close it and choose
   **Open GitHub again**.
3. **Install.** Pick the repos the runner may use and click **Install**. Nekko notices by itself,
   even if you close the tab.
4. **Confirm.** Choose the repos this Mac serves: up to 20 for an org, one for a personal account,
   because GitHub has no account-wide runners. If you add repos on GitHub, choose **Check again**.
   If an install returns more than 5 repos, none start ticked. **Advanced: runner label** changes
   the label, which defaults to `nekko-cloud-mac`. **Continue to Mac setup** saves the connection
   and goes on to the next step, [Set up this Mac](#set-up-this-mac).

Leaving is safe. The app and its key are kept from the moment GitHub creates it, so if you close
the sheet, cancel or quit Nekko, **Connect GitHub** picks up at Install with the same app. It does
not make a second one. To remove an app you no longer want, delete it on GitHub: under **Settings >
Developer settings > GitHub Apps**, choose the app, then **Advanced**. GitHub has no way for Nekko to
do that for you.

The app gets **Actions: Read and write** and **Metadata: Read**. An org's app also gets
**Self-hosted runners: Read and write**, and a personal account's gets repository
**Administration: Read and write**. Why those: see [below](#create-the-github-app). Its key is saved
in this Mac's keychain and never shown.

**A public repo.** The sheet warns you and won't continue until you choose **Require approval for
outside contributors**. The runner stays off until GitHub holds outside contributors' jobs for your
approval. Nekko sets that for you before Mac setup: a repo's app can, and for an org it uses `gh`
when that is signed in with enough access. Otherwise the sheet links to the setting: choose **It is
on, continue to Mac setup** once it is. If you choose **Leave it off**, the sheet closes and the
runner stays off, even after the image is built. Turning it on from the runner card is refused until
you have set it: choose **Connect GitHub** again to finish. See [Use it in a workflow](#use-it-in-a-workflow) for what else a public
repo needs.

**A Free org.** An org on GitHub's Free plan cannot limit a runner with runner groups, so Nekko
offers one repo instead, and that app gets repository Administration. Without `gh`, Nekko can't see
the plan, so choose **On the Free plan? Connect one repo instead** on the first screen. If you don't,
Confirm stops with the reason and a link to delete the app. Delete it, connect again and choose that
link.

## Set up this Mac

Jobs need a VM image. The second step builds one here, with no terminal and nothing to paste. It
needs macOS 27 and 110 GB free: most of it is the VM itself (about 55 GB with Xcode and the
simulator inside), the 26 GB macOS image is deleted once it is installed, and 25 GB stays free for
you. The sheet shows what it will download, what it copies from this
Mac and how much space it needs. Pick a [mode](#how-this-mac-helps) and choose
**Download and set up**. If this Mac already has an image, only the mode is asked.

The build takes about 30 minutes plus the download, and runs by itself:

1. **Check this Mac.** If it cannot go on, it says why before anything is downloaded, for example
   "Update this Mac to macOS 27 to set it up here."
2. **Download the macOS image** from Apple.
3. **Install the macOS VM**: macOS goes into a new VM, not onto this Mac.
4. **Add Xcode and tools.** Your Xcode is copied in, and the iOS simulator, Homebrew, `node`, `gh`
   and `jq` are added (workflows run these before any setup step of theirs, as on GitHub's
   hosted Macs).
   With no Xcode on this Mac the sheet offers **macOS only**; install Xcode for iOS jobs.
5. **Lock the VM down.**
6. **Test a boot.** Then the image goes in and the runner turns on in the mode you chose.

Choose **Continue in the background** to close the sheet: the runner card shows the same stage and bar, and **Details** opens the
sheet again. Quitting Nekko pauses the build, and **Resume setup** picks up where it left off. The
build holds the Mac awake while it works, and pauses with its reason on screen when there is no free
VM slot, memory is critical, the Mac is hot, the disk is too full, or, from the install on, the Mac
is on battery. A stage that boots a VM takes a place from the runner: an idle runner VM stops at
once, and a runner VM with a job is waited for ("Waiting for a CI job to finish"). Linux VMs, such
as Docker Desktop's, take no place. If a stage fails, **Setup stopped** gives the reason, **Show log** the detail, and
**Try again** restarts that stage, except that a failed lockdown goes back to before Xcode, because
it runs once per image. **Cancel setup** deletes the build and leaves an image already in use alone.

When it finishes, **This Mac is ready** offers **Connect to a workflow now**, or see
[Use it in a workflow](#use-it-in-a-workflow). If the runner is off, the sheet says so instead. A
runner you connected while the build was running gets its mode then.

**Rebuild image** in the runner's settings runs the same build, which is how macOS, Xcode and runner
updates arrive. The runner keeps working on the old image until the new one passes its test boot,
and keeps its mode and its on or off state.

Nekko keeps the downloaded macOS image, so a rebuild skips the download while Apple's newest macOS
is still the one you have. A newer macOS replaces it, and it is deleted first if a build needs the
space.

**Update scripts**, beside **Rebuild image**, is for an update to Nekko's own scripts inside the
image. It copies the image, writes the new scripts in and test-boots the copy, in a few minutes. A new
macOS or Xcode still needs **Rebuild image**.

### Missing tools

An image set up by an older Nekko may lack `node`, `gh` or `jq`, and a job that runs one
before its own setup fails in seconds with `command not found`. The runner card then says, for
example, "node and gh are missing from this Mac's runner image. Jobs that need them will fail."
It may also lack `zstd` and `gtar`. Jobs still pass without them, but `actions/cache` falls back
to gzip and its caches save slower, so the card says "zstd and gtar are missing from this Mac's
runner image, so caches save slower." An image set up after these two were added still has them
but no record of them, so it shows the notice once. Either way, choose **Install them**: Nekko copies the image, starts the copy once to install them with
Homebrew, checks its disk for them and test-boots it: minutes, not a rebuild's half hour. The image in use keeps
taking jobs until then, and the sheet shows the stages and any failure like setup does.

## Use an app you already have

To make the app yourself, or if you already have one, choose **Use an app I already have** on the
first screen.

### Create the GitHub App

1. On GitHub, open **Settings > Developer settings > GitHub Apps > New GitHub App** for your
   account, or the same page under your org's settings for an org runner. Give it any name and
   homepage URL, and turn off **Webhook** (the runner asks GitHub itself).
2. Under **Permissions**, grant:
   - for a **repo runner**: Repository permission **Administration: Read and write**;
   - for an **org runner**: Organization permission **Self-hosted runners: Read and write**;
   - for both: Repository permission **Actions: Read and write** (to see queued jobs and re-run
     a job lost to sleep) and **Metadata: Read** (GitHub sets this one for every app).
3. Create the app and copy its **App ID** from the app's General page.
4. On the same page, **Generate a private key**. GitHub downloads a `.pem` file.
5. Choose **Install App**, install it on the account or org, and pick the repos it may use. The
   **installation ID** is the number at the end of the installation page's address
   (`.../settings/installations/12345678`).

Why those permissions: GitHub requires Administration (write) on the repo, or Self-hosted runners
(write) on the org, to create a just-in-time runner config and to remove a runner, and Actions to
list workflow runs and re-run a job. See GitHub's
[permissions required for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)
(the "Self-hosted runners", "Administration" and "Actions" sections) and the
[self-hosted runners REST API](https://docs.github.com/en/rest/actions/self-hosted-runners).

### Connect this Mac

In **Automations > CI runners**, choose **Connect GitHub**, then **Use an app I already have**. The
sheet has three steps:

1. **Install app.** Paste the App ID, the installation ID and the whole private key file. The key
   is saved in this Mac's keychain, and only after GitHub accepts it. It is never shown again,
   logged or kept by the window once the sheet closes.
2. **Org or repo.** Choose **A repo** (`owner/name`) or **An org** and list the org's repos the
   runner may serve (names or `org/name`, comma or newline separated). Public repos are refused
   unless you tick **Allow public repos**: anyone can open a pull request on a public repo, and its
   workflows could ask for this Mac. If you allow them, keep "Require approval for all external
   contributors" on in the repo's Actions settings so fork pull requests wait for you, and see
   [Use it in a workflow](#use-it-in-a-workflow). The
   **Runner label** defaults to `nekko-cloud-mac`; letters, digits, dot, dash and underscore, up to 64.
3. **How this Mac helps.** Pick a mode (below), then **Start runner**. If GitHub refuses (a
   revoked key, a public repo you did not allow, the wrong account), its reason shows on this
   step and everything you typed stays.

## Use it in a workflow

**Connect to a workflow** on the ready screen or the runner card opens a new chat with the message
already in the composer: your runner's label and repos, and what to do. Read it and press **Send**.
The agent reads your workflows, asks which ones should run on this Mac, and opens a pull request
for the ones you pick. Nothing changes until you pick, and the result is a pull request to review.
With no model set up, set one up first; the button stays on the runner card.

To do it by hand, point a job at the runner with all four labels:

```yaml
jobs:
  build:
    runs-on: [self-hosted, macOS, ARM64, nekko-cloud-mac]
```

Use your own label in place of `nekko-cloud-mac` if you changed it.

To fall back to a GitHub-hosted Mac when yours is busy or away, add a small job that picks the
runner first: [`.github/actions/pick-runner`](https://github.com/nekko-labs/nekko-agent/tree/main/.github/actions/pick-runner)
outputs your runner's labels when one is online and idle, and the hosted label otherwise. It
needs a read-only token in a secret (repository **Administration: Read-only** for a repo runner;
for an org runner, set its `org` input and use organization **Self-hosted runners: Read-only**
from an org admin, since for anyone else GitHub answers 403 and every run goes to hosted), and it never fails the run: no token (as on a fork pull
request), an API error or a timeout all give the hosted runner. Nekko Agent's own
`ios-native.yml` uses it.

**Pick through Nekko Cloud** (Pro or Enterprise). In the runner's settings, tick **Let the Nekko
Cloud picker send jobs here**: this Mac then tells Nekko Cloud, every 30 seconds, its runner label,
the repos it serves and how many VMs could take a job right now (none while it waits for you).
Give the picker the Cloud address and let the job ask GitHub for an ID token; no secret is needed:

```yaml
jobs:
  pick:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    outputs:
      runs-on: ${{ steps.pick.outputs.runs-on }}
    steps:
      - uses: actions/checkout@v4
      - id: pick
        uses: ./.github/actions/pick-runner
        with:
          cloud: https://nekko-agent-api.fly.dev
  build:
    needs: pick
    runs-on: ${{ fromJSON(needs.pick.outputs.runs-on) }}
```

Nekko Cloud answers only for a repo a Mac with live status serves, holds the VM it hands out for
3 minutes so two jobs at once do not both get it, and otherwise says to use the hosted runner. If
Cloud cannot answer, the picker carries on with the token check above, then hosted. A fork pull
request gets no ID token, so it goes hosted. If Cloud refuses this Mac (no plan, signed out), the
reason shows under the setting.

**On a public repo, the picker does not keep fork code off your Mac.** A pull request runs its
own copy of the workflow file, so a fork could name your runner directly. Before you point a
public repo's jobs at this Mac, turn on **Require approval for all external contributors** in the
repo's **Settings > Actions > General**, connect the runner to an org, and in the org's
**Settings > Actions > Runner groups**, set the runner's group to **Selected workflows** listing
only the workflows on your default branch that may use it. See GitHub's
[managing access to self-hosted runners](https://docs.github.com/en/enterprise-cloud@latest/actions/how-tos/manage-runners/self-hosted-runners/manage-access).
Every branch you list there is trusted: a branch that collects other people's unreviewed changes
(such as a batch branch built from open pull requests) lets anyone with write access run code on
your Mac. The VM is the second layer: a job that gets in still only reaches the public internet.

## Linux jobs

Apple allows two macOS VMs per Mac, but no such limit applies to Linux. Jobs that don't need
macOS (lint, unit tests, server builds, Docker-based tests) can run in Linux VMs on the same Mac,
beside the macOS ones.

1. Open the runner's settings and set **Linux slots** (0 to 4).
2. Choose **Set up Linux image**. Nekko downloads Ubuntu 24.04 from Canonical (about 600 MB,
   each file checked against Canonical's published SHA-256), installs the runner and Docker, and
   test-boots it. It takes a few minutes and needs no Xcode. **Rebuild Linux image** later picks
   up a newer Ubuntu.
3. Point Linux jobs at it:

```yaml
jobs:
  test:
    runs-on: [self-hosted, Linux, ARM64]
```

Or use your label with `-linux` on the end (`nekko-cloud-mac-linux` for the default label). On
GitLab the tag is `<your label>-linux`.

Each Linux VM is Ubuntu 24.04 on ARM64 with Docker (so `services:` and `container:` work), git,
build-essential, Python and the usual command-line tools. The `runner` user has passwordless
`sudo`, as on GitHub's hosted Ubuntu runners, so `sudo apt-get install` works in a step. Like a
macOS VM, it runs one job, then is deleted, and it reaches only the public internet.

Things to know:

- **ARM64 only.** Jobs that need x86_64 (`X64`) binaries or images stay on hosted runners. Most
  tools and Docker images publish ARM64 builds.
- **Booted on demand.** A Linux VM starts when a Linux job is queued and reaches its runner in
  seconds, so none is kept ready.
- **Memory comes after macOS.** Linux VMs use the same memory per VM and share the runner memory
  with the macOS slots, which keep theirs first. When the budget is used up, the extra Linux slot
  is greyed and says so.
- **Other apps' VMs.** A Linux VM another app runs (Docker Desktop, for example) still counts
  toward Apple's two macOS places, because Nekko cannot tell its kind from outside.

## How this Mac helps

The mode decides when the runner may take a job. You choose it when you
[set up this Mac](#set-up-this-mac) and can change it any time in the runner's settings.

- **Balanced: in the background** (default, recommended). Takes jobs while you work if there's
  headroom.
- **Do not disturb: Only run when I'm idle**. Only when you're away and plugged in. Steps aside
  the moment you need the Mac.
- **Runner first**. For a docked Mac that mostly runs CI. Jobs finish even when you're busy.

**VMs kept ready** (0, 1 or 2; default 0) is how many VMs stay booted and waiting, so a job starts
at once. Each holds its memory while it waits. Apple allows 2 macOS VMs per
Mac, so 2 is the most, and it needs **macOS slots** at 2 (choosing 2 when you connect sets that for
you). A ready VM still waits for the mode: with Do not disturb it boots only while you're away.
The Running monitor lists it as **VM ready for a CI job**, with its memory under **Nekko > CI runners**.
To get that memory back, set **VMs kept ready** to 0: a VM then starts when a job is queued.

**The saved VM** keeps that start short. While the runner is idle, Nekko boots one VM, lets it warm
up, saves it to disk and powers it off; the runner shows **Preparing a saved VM** meanwhile, for
about 15 minutes. Each macOS job then starts from its own copy, which is deleted after the job as
before. It holds no memory, takes about 2 GB of disk, and never had a job or a token in it. Nekko
makes it again when the image, the VM's CPU or memory, or macOS changes. To save the most time, use
the newest iPhone Pro simulator the image already has: it was started once before the save, so it
boots in well under a minute. A simulator your job creates still takes minutes to boot the first
time. If a copy doesn't start, the job gets a normal boot instead, so there is nothing to set up or
fix. macOS can't open a saved VM while the screen is locked, so jobs that arrive then boot normally
too. If your Mac is locked whenever it runs jobs and you want them to start at once, keep 1 VM
ready.

Your own work comes first while the saved VM is being made. When your apps are busy or the Mac runs
hot, that VM is paused: it uses no CPU, keeps its memory, and goes on where it was once the Mac is
free. A waiting job, an image build, tight memory, sleep, a battery below what the mode allows or a
network you don't trust stops it instead. The runner then says why and when it tries again, for
example **Stopped making a saved VM (memory is tight). Next try after 14:05.** The wait is 10 minutes
the first time and doubles each time, up to 4 hours. The same reason and wait are in
`~/.nekko/nekko-agent/logs/nekkod.log`. Meanwhile jobs boot normally.

## Keep awake

- **System default**. The Mac follows its own Energy settings. If it sleeps mid-job, the job is
  lost and re-run (when **Re-run jobs lost to sleep** is on). A job cut off because Nekko
  quit or restarted is audited as lost and re-run the same way when Nekko starts again.
- **While a runner is active** (default). Keeps the Mac from sleeping while a job runs and lets
  it sleep when the last one ends. The display can still sleep.
- **Always**. Keeps the Mac awake whenever the runner is on and allowed to take jobs.

None of them can stop sleep when the lid closes on battery, when Low Power Mode turns on, or when
you choose Sleep.

## Settings

Open them with the gear on the runner card. The sheet always shows what the runner actually
kept: if you save a value outside its range, the saved value is the nearest allowed one.

- **Runner**: on or off. Turning it off stops and deletes any running VM.
- **Priority**: the three modes above.
- **Keep awake**: the three choices above.
- **macOS slots**: 0, 1 or 2 VMs at once. Apple allows 2 per Mac, so 3 is not offered. If
  another app is running a macOS VM, or memory allows only one, the card greys the extra slot and
  says why.
- **Linux slots**: 0 to 4 Linux VMs, with no Apple limit (see [Linux jobs](#linux-jobs)).
- **Suggested size**: what size VM your jobs need, from what they used. A VM holds all its
  memory from boot whether a job needs it or not, so a smaller fit leaves more for you, and a job
  that swapped or kept every vCPU busy gets more. After 2 jobs at the current size, the row says
  either **Fits your last N jobs** or suggests a size with the reason, and **Apply** saves it at
  once for the next VM. A suggested change also shows as one line on the runner card ("Your last
  2 jobs suggest 6 vCPUs, 14 GB per VM (now 6 vCPUs, 10 GB).") with **Apply**, and **Not now**,
  which hides that suggestion until the daemon suggests a different size. It never goes over what this Mac can give each slot, never cuts
  below GitHub's standard hosted Mac (3 vCPUs, 7 GB), and never cuts below what any job of the
  last 30 days needed, at whatever size it ran, so two light jobs cannot shrink a VM your heavier
  jobs need. Each job's VM samples its own CPU and memory
  every 5 seconds; the samples stay on this Mac and only their summary is kept, on the job's line
  in `runners/audit.jsonl`.
- **Memory per VM**: 4 to 64 GB, for macOS and Linux VMs alike.
- **Total runner memory**: **Use the recommendation** (the sheet shows
  `Recommended: N GB for this Mac`), or your own figure from 4 GB up to 75% of the Mac's memory.
- **CPU per VM**: **Mode default**, or 2 up to the Mac's cores minus 2. The mode default is
  shared between your macOS slots, so two slots on a 10-core Mac get 4 vCPUs each.
- **Disk**: an image budget of 50 to 4000 GB, and a free-disk floor of 10 to 1000 GB below which
  no new VM starts.
- **Only when**: **On power**, **Trusted networks**, **Never on hotspots**, and
  **Let jobs use the internet directly while a VPN is on**. Job traffic never goes through a VPN
  tunnel; with that switch off, the runner waits while a VPN carries all of the Mac's traffic.
  With **On power** off, Balanced still takes jobs on battery only above 80% charge, Runner first
  above 50%, and Do not disturb never. A charge the Mac can't read counts as too low.
- **Trusted networks**: up to 32, recognised by the router's hardware address and listed as
  `gw:...` ids. Open the gear, find **Trusted networks**, check **Current network**, then choose
  **Trust this network** and **Save**. The runner checks the physical router again before saving,
  even when a VPN carries the default route. If the router changes or can’t be identified, it
  isn’t approved. Reconnect to Wi-Fi or Ethernet and wait for detection. Approving a router
  doesn’t override the VPN or hotspot rules.
- **Safety**: **Re-run jobs lost to sleep**.
- **Max job time**: 30 min, 1 h, 2 h or 6 h (the runner accepts 10 minutes to 24 hours).

Until the runner has read this Mac once, memory and CPU show "Waiting for this Mac's first
reading." instead of numbers. On a Mac that cannot run VMs they show the reason instead, and the
runner card reads "VM size unavailable".

Not in this version: Linux slots, a schedule, a switch for fork pull requests and a build cache
switch. Their stored values are kept as they are.

## Get more out of one Mac

Apple allows 2 macOS VMs per Mac, and each VM runs one job and is then deleted. So when your jobs
are CPU-bound test suites, one bigger VM usually beats two small ones: set **macOS slots** to 1 and
give that VM more **CPU per VM** and **Memory per VM**, then let the job run its tests in parallel
inside it. Two small VMs suit many short jobs that each use little CPU.

For Xcode tests, have the job split its test classes across several simulator clones, sized from
the VM it landed in:

```sh
WORKERS=$(( $(sysctl -n hw.ncpu) / 2 ))   # about one simulator per 2 vCPUs
MEM=$(( $(sysctl -n hw.memsize) / 6442450944 ))   # and about 6 GB of the VM for each
[ "$MEM" -lt "$WORKERS" ] && WORKERS=$MEM; [ "$WORKERS" -gt 4 ] && WORKERS=4
xcodebuild test-without-building ... \
  -parallel-testing-enabled YES -parallel-testing-worker-count "$WORKERS"
```

Parallel tests suit tests that keep their state inside the simulator. Keep serial the ones that
share something outside it: a server or port on the host, a fixed file the job reads afterwards,
or settings changed on the simulator from the job's script (each clone starts from the original
simulator, not from those changes). Nekko Agent's own `ios-native.yml` splits its first-run suite
this way and keeps its live journeys serial. At 4 GB a simulator, a 10 GB VM ran two clones and
swapped its way into timeouts; with 6 GB it runs them one at a time.

Linux jobs will get their own Linux slots, which Apple's limit does not cover.

## Why a runner is waiting

A waiting runner card lists every reason it is not taking jobs:

- The runner is off.
- All automations are paused.
- It is outside the hours you allowed.
- This Mac is on battery, below what this mode allows.
- Low Power Mode is on.
- This network is not one you trust. Add it in runner settings.
- This Mac is on a hotspot or a metered network.
- A VPN carries all of this Mac's traffic. Turn on "Let jobs use the internet directly while a VPN is on" to take jobs anyway.
- Memory is under pressure.
- Memory is critically low, so any running VM was stopped.
- This Mac is running hot.
- This Mac is too hot, so any running VM was stopped.
- Free disk is below the floor you set.
- A macOS security update has waited more than 7 days. Update this Mac to take jobs again.
- There is not enough free memory for another VM right now.
- Still reading this Mac's state. No new VM starts until it is known.
- You're using the Mac.
- Your apps are using most of the CPU.

A newer version of the runner may add a reason this app does not know yet; it shows as
"A condition is not met."

## Jobs

Below its slots, the runner card lists its jobs in three groups (the Automations panel
shows the first two as one list without group labels, and the third behind one **Completed** row). A running job is listed here and not again on its slot. A group with nothing in
it is left out.

**Queued** lists jobs waiting on GitHub for a runner with this runner's label, with how long each
has waited. Each one offers:

- **Start now** starts a VM for that job right away, as if the runner were in **Runner first**,
  even when your mode would hold it (for example Do not disturb while you type). The job then runs
  to the end under Runner first's rules. The hard limits still apply (low memory, heat, low disk,
  Low Power Mode and Apple's limit of 2 macOS VMs), and so do your own conditions under **Only
  when** (on power, trusted networks, hotspots, VPN). When one of those blocks it, the button is
  off and says why. GitHub hands the new VM whichever matching job is first in line, which is usually
  the oldest. For a Linux job (when you have Linux slots), it starts a Linux VM instead.
- **Skip** keeps this Mac from starting a VM for that job, so another runner or a hosted Mac
  can take it. A VM this Mac already has waiting may still pick it up, because GitHub decides
  which ready runner gets which job.
- **Undo** takes back either.

**In progress** shows each running job: **Working on** and the job, linked to its page on GitHub,
how long it has run, and how far it has got, "Step 8 of 12: Build and test iOS · 58%", with a bar
for that percent. The percent counts the job's finished steps; GitHub reports no finer progress,
and GitLab reports no steps, so a GitLab job shows no bar. Each running job has:

- **Live log**: what the VM prints, read again every few seconds: the runner starting, then the
  output of each step as it runs (with secrets masked, as on GitHub). The step output needs an
  image with the current scripts (**Update scripts** in runner settings).
- **Re-run**: cancels the run and starts the job again once GitHub has finished cancelling it.
- **Cancel**: cancels the run. GitHub can only cancel a whole workflow run, not one job, so both
  ask first.

## Completed jobs

The **Completed** group lists the last five jobs, one line each: when it ended, the workflow and job,
how it ended and how long it ran. **Job** opens the job on GitHub, and **PR #N** opens the pull
request it ran for (GitHub names no pull request for a run from a fork, so those show none).
**Re-run** runs that job again on GitHub.

Click a line to see the VM step by step (started, online, running the job, stopped, deleted,
each with its time), the end of the job's log, read from GitHub when you open it, and the VM's
own log: what the VM printed while it started the runner, took the job and shut down. That last
one is where to look when a job never reached GitHub. The logs only load for jobs this runner ran.

The two logs have different sources:

- **Job log** comes from GitHub and needs a match between the VM runner and its job. If no match
  was found, open the workflow run in GitHub Actions to read its log there. Nekko searches a
  bounded recent history, including earlier attempts; a busy history or delayed GitHub result
  can still leave an unidentified job. Old unidentified entries are not backfilled.
- **VM log** comes from inside the VM. Updating Nekko does not update an existing image's
  guest scripts. Open runner settings and choose **Update scripts**, then wait for its test
  boot to finish before checking a job in a newly started VM. This updates future VMs, not a VM
  already running or a log lost when its VM was deleted. Empty output or a collection failure
  can also leave no saved log; the message alone does not prove the image is old. This Mac
  keeps the last 20 nonempty VM logs, up to 1 MB each: the first 256 KB and the latest output,
  with a note between them of how much was dropped.

Runner settings **Save** shows **Saving runner settings…**, prevents edits and dismissal while
saving, and closes with a confirmation after the service accepts the change. On failure, the
sheet stays open with your edits and the service's error beside **Save**, so you can retry.

## The menu bar dot

While any job VM exists (starting, running or cleaning up) or the runner is keeping the Mac
awake, the Nekko icon in the menu bar gets a small green dot, and its tooltip reads
"Nekko Agent · CI runner active". The menu then shows, under the service items,
`CI runners: 1 VM running` (or `2 VMs`) and, while the Mac is kept awake,
`Keeping this Mac awake for CI`. These lines are information only.

## Remove a runner

In the runner's settings, choose **Remove runner** and confirm. Its VMs stop and are deleted,
its GitHub registration is removed, and the app's private key is deleted from the keychain once
no other runner uses that app. Uninstall the GitHub App on GitHub if you no longer want it.
