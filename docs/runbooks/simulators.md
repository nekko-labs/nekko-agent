# Simulators and emulators

How an agent uses an iOS simulator or Android emulator on a shared Mac without leaving
it running. On 2026-11-15 five simulators sat booted on Philip's Mac, one for nine
days, and held the load average above 80 (#2814).

## Reserve one first

If you have the `simulator` tool, use it instead of booting a device yourself: `reserve` gives
your chat a started device no other chat can use, `screenshot` shows you its screen (a file saved by `simctl` or `adb` does not), `release` gives it back. Name it by the id you
got, never `booted` or `all`. Everything below is for when you do not have the tool.

## Shut down what you boot

- **When your task ends, shut down every simulator or emulator you booted**, unless the
  user asked you to keep it running. Do it in the same turn that finishes the work, also
  when the work failed:
  ```
  xcrun simctl shutdown <udid>
  adb -s emulator-<port> emu kill
  ```
- A simulator you created for the task (`simctl create`), delete as well:
  `xcrun simctl delete <udid>`. `scripts/ios-evidence-local.mjs` already creates, boots
  and deletes its own.
- Never shut down a device you did not boot: another chat, or the user, may be using it.
  `xcrun simctl list devices booted` lists them, and the app's Hardware monitor says which
  chat last used each one.
- Reuse a simulator you booted for the same runtime rather than booting another one. Never
  use one another chat is using: an install or a theme change there breaks its test.
- Name a device you create after the task (`Nekko-<issue>-<what>`), so a person reading
  the Hardware monitor knows what it is for.

## When you are refused a boot

Nekko Agent limits how many simulators are booted at once, by the computer's processor and memory
unless the user chose a number (**Most at once**, under Simulators in the Running monitor), and refuses the command that would boot another. Do other work
or wait for one to shut down, then run it again. Do not get around it with a script, and do not shut
down a device you did not boot.

## Never boot a new iOS 27.0 device

A fresh iOS 27.0 simulator can crash Apple's wallpaper service, which puts "PosterBoard quit
unexpectedly" over the user's desktop (#5380). Create devices on iOS 27.2
(`com.apple.CoreSimulator.SimRuntime.iOS-27-2`), as `scripts/ios-evidence-local.mjs` does, and
give `xcodebuild` that device's id: a destination by name alone may pick or clone a 27.0 one.
Matching CI's 27.0 runtime is the only reason not to; tell the user first.

27.2 is not immune: on 2026-12-24 a 27.2 device's `WidgetRenderer_Default` was killed twice for
taking over 10 seconds to start while the Mac was at 100% CPU. Keep heavy builds and tests off the
Mac while a device boots.

## Boot headless

Boot with `xcrun simctl boot <udid>` and do not open Simulator.app unless the user asked
to watch: a shown Simulator window costs WindowServer time on top of the device's own.
The chat's Simulator panel in Nekko Agent shows the screen without it.

## The simulator app has an iPhone's stack

An iPhone gives the app's main thread 1 MB of stack; the simulator gives it 8 MB. So
`apps/ios/project.yml` links the simulator app with `-Wl,-stack_size,0x100000`, and a SwiftUI
view too deep for a phone crashes in the simulator and in CI too (#5051). The linker allows
that flag on a main executable only, so simulator builds have no separate debug dylib.

To read stack use per frame after such a crash (`KERN_PROTECTION_FAILURE` in the stack guard):

1. Build Release with the fixtures, as TestFlight's optimizer lays out the stack:
   `xcodebuild -configuration Release SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG ...`.
2. Launch it with a fixture (`xcrun simctl launch <udid> dev.nekkolabs.nekkoagent -uiTestPhoneParity`),
   attach `lldb -p <pid>`, `continue`, and do what crashes.
3. At the fault, the difference between one frame's `sp` and the next older frame's is that
   frame's stack. One SwiftUI `body` taking hundreds of KB is a long modifier chain over a big
   tree: erase the tree (`AnyView`) or split it into its own `View`.

To find the headroom, link with a smaller `-stack_size` (`0x80000` is 512 KB) and try again.

## Name the device in your commands

Nekko Agent ties a simulator to the chat whose commands name it (by UDID or name, or
`booted`), so the user sees which chat is using it. Pass `-destination
'platform=iOS Simulator,id=<udid>'` rather than a generic name when more than one
device is booted.
