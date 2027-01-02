# Changelog

## 2.2.0-beta.1 - 2026-12-28

- Upgrade `engines.node` to `^22.20.0 || ^24.0.0 || ^26.0.0` and `devDependencies.homebridge` to `^2.6.0` (`@homebridge/hap-nodejs` `2.4.0`).
- Add opt-in `media.architecture: "modern"` support for the HAP-NodeJS 2.4.0 `cameraCapabilities` (HKSV3) architecture with on-demand HEVC + Opus fMP4 streaming, library-managed WebRTC remote views, `onCameraProblem` logging, and automatic fallback to `legacy`. Default remains `legacy`.
- Use a single `960x540@20fps` (`600/660 kbps`) tier for the `lowPower` profile in `modern` mode so CPU-constrained hosts without hardware HEVC encoding don't drop RTP packets running two software `libx265` transcodes simultaneously; `adaptive` and `quality` advertise 3 tiers (1080p30, 720p30, 360p15).
- Extend FFmpeg capability probing (`src/ffmpeg-capabilities.ts` and `src/hksv-options.ts`) to filter `hevc_v4l2m2m` / `hevc_videotoolbox` and select `copy` (when Ring SDP negotiates HEVC) before hardware or `libx265` encoding, with `-pix_fmt yuv420p`, low-latency `libx265` flags, and a larger local UDP RTP receive buffer (`-buffer_size 2097152 -max_delay 500000`).
- Protect all HAP-NodeJS 2.4+ modern camera, audio, buffer, key, certificate, and zone services in `BaseAccessory.pruneUnusedServices()` and mark the modern controller's `motionService` as in use so cameras are never pruned.
- Await `loadSnapshot()` on cold-start snapshot requests in `modern` mode instead of immediately throwing `No Snapshot Cached`.
- Scope in-flight `startModernTierDemand()` work (`acquire()`, `getSdp()`, `isUsingOpus`, `getFfmpegCapabilities()`, `createTranscoder()`) to a per-demand `AbortController` so dropped Ring calls settle immediately instead of waiting for HAP-NodeJS's 30-second timeout.
- Log `warning`-level `onCameraProblem` events (`tier-stalled`, `tier-resumed`, `recording-timed-out`, etc.) via `logInfo` and `error`-level events via `logError`.
- Add `Camera.replaceConfiguration()` using `accessory.replaceController()` (Homebridge 2.6.0+ / HAP-NodeJS 2.4.0+) for safe runtime reconfiguration without restarting.

## 2.1.2 - 2027-01-02

No change to how the plugin works.

- README: the **Certified by Homebridge** badge, which shows the plugin's current status by itself.

## 2.1.1 - 2027-01-02

Fixes from Homebridge's code review.

- **Fixed: a door unlocked during an internet outage opened by itself when the internet returned.** ring-client-api retries a request without a limit, so an intercom unlock tapped during an outage was sent once the connection came back, and a lock from the Home app didn't cancel it. Lock and alarm commands waited for Ring's connection without a limit too. Now each gives up after a few seconds and is never sent later: the intercom and the lock show an error in the Home app ("No Response"), the alarm is logged and shows Ring's mode again, and a lock cancels an intercom unlock that hasn't reached Ring. The same goes for the panic buttons (a panic or its disarm), the alarm's and cameras' siren switches, the water valve, and changing the Mode accessory, which also isn't held back while Ring hasn't reported the mode yet.
- **The Mode accessory is kept when Ring doesn't answer** whether the location has modes (an error, or no answer within 15 s, which no longer holds up the other accessories' setup), instead of being removed with its room and automations. Only Ring saying the location has no modes removes it.
- **A failed read of the location mode can't stop Homebridge any more.** The plugin polls the mode itself now, and logs a failed read; ring-client-api's polling didn't catch it.
- **An alarm mode Ring reports that the plugin doesn't know keeps the last state** (and is logged once), instead of showing the alarm as disarmed. **A thermostat with no temperature reading keeps its last one** instead of showing 22 °C, and 0 °C now shows as 0 °C (it was shown as 22 °C too).
- ffmpeg-for-homebridge 2.2.3, with tar 8, in the lockfile: `npm audit --omit=dev` reports nothing (it's what Homebridge installs since 30 December).

## 2.1.0 - 2026-12-20

- Pass Motion to Another Plugin also sends the end of a motion sensor's motion, as `{"cleared":"<name>"}`, so the other plugin can tell how long it lasted (homebridge-brilliant-local 0.5.0-beta.6 and later write it into their sensor level log for the calibration report). For an input fed by several sensors, the end is sent when the last of them clears. Cameras and doorbells send no end. A listener that doesn't understand it answers `bad request`, and then no more ends are sent to that input until Homebridge restarts; nothing about ends is ever logged as a warning, so older listeners see no change.

## 2.0.0 - 2026-12-20

Passing motion on is no longer tied to one plugin: any plugin can listen for it.

- **Breaking:** if you pass Ring motion to homebridge-brilliant-local, set **Socket of the Other Plugin** (`motionForwardSocket`) to `brilliant-local/motion-input.sock` after updating, or motion is no longer passed on (the log and the Devices tab say so).
- New setting **Socket of the Other Plugin** (`motionForwardSocket`), under Pass Motion to Another Plugin: the socket the receiving plugin listens on, absolute or relative to Homebridge's storage folder. There is no default: until now motion always went to homebridge-brilliant-local's `brilliant-local/motion-input.sock`.
- The README documents the protocol for plugin authors (one JSON line out, one answer back), and the settings, the Devices tab and the log no longer name one plugin.

## 1.8.1 - 2026-12-18

The Devices tab, made clearer and complete.

- Device types are shown in words (Doorbell, Motion sensor, Base station, Keypad) and are readable in dark mode; two devices with the same name are flagged and the end of their IDs is in bold.
- A device can now pass its motion to several inputs: each is listed with a Remove button, and a box adds another (Enter works). Each change is saved at once, together with any unsaved changes on the Settings tab, and the page says so.
- Lines in the settings that are not matched to one listed device (a device that is gone, a Ring ID, a name two devices share) are shown, and can be removed, instead of being hidden; nothing is deleted unless you remove it. Changes are made one at a time, the list keeps its place and the cursor after a change, and no more than 64 lines can be added.
- Devices without motion say so; the list shows a count; the Devices tab has proper tab accessibility attributes and the refresh button is named "Refresh the list".

## 1.8.0 - 2026-12-18

A Devices tab in the plugin's settings, and a fix for passing motion on by ID.

- New **Devices** tab: lists the Ring devices the plugin found at its last start, with their names, types, IDs and whether they are hidden from HomeKit, so an ID in `hideDeviceIds` can be told from a name. For each motion sensor, camera and doorbell it has a field for the motion input of another plugin (`motionForward`), with Save, and a button to copy the ID. The list is saved in Homebridge's storage folder at each start (names and IDs only) and is filled after the plugin has started once.
- Fix: `motionForward` accepted a device's name but not the ID the log shows, although the README said it did. Both work now (and the Ring device ID).

## 1.7.0 - 2026-12-18

Motion from a Ring sensor can now turn on a Brilliant light, without a Home automation.

- New setting **Pass Motion to Another Plugin** (`motionForward`): lines of a Ring device (a motion sensor, camera or doorbell, by its Ring name or the ID from the log) and the name of a motion input in homebridge-brilliant-local 0.2.11 or later. Each time the device starts to see motion, the plugin sends that input's name over a private local socket in Homebridge's storage folder. Best effort: without that plugin nothing happens (the log says so once), and Ring's own accessories never depend on it. Nothing about the Ring account is sent. See the README.

## 1.6.1 - 2026-12-14

For Ring Intercom Video (#156). Tested as 1.6.1-beta.1 and 1.6.1-beta.2 by the reporter of #156 with
their Ring Intercom Video: 2.2–3.2 s for a ring's snapshot (beta.1), and one press rings once (beta.2).

- **Ring Intercom Video snapshots** come from the intercom's own video. Ring has no snapshot for it: the plugin asked Ring for one at an address that answers 404 for this device, so doorbell notifications came without a picture and the log filled with 404s (Ring's own Visitor Snapshot needs a Ring subscription). Now:
  - **On a ring**, the plugin takes one frame from the intercom's call and HomeKit's doorbell event (and so the chime on your Apple devices) waits for it, a few seconds and at most 6 s, so the notification shows the visitor. If no frame comes in time, the notification shows "Someone Rang — No picture of this visitor", never an earlier visitor's picture. With HKSV on, that call then stays open 20 s for the recording the ring starts, as the earlier "pre-warm" did (which this replaces). Without HKSV, a ring now opens a short call for the frame.
  - **A live view** also takes a frame for the camera's tile.
  - The last frame stays the camera's snapshot until the next one; before the first, the Home app shows "No Snapshot Yet — Shown after the next ring or live view". Ring is no longer asked for a snapshot of this device.
  - The log shows "Snapshot taken from the stream for … (ring, N s)" or "No snapshot from the stream …" for each ring.
  - These changes are only for Ring Intercom Video; homebridge-ring has no camera for intercoms, and other cameras are unchanged.
- **Ring Intercom Video:** one press of the intercom's button now rings once in HomeKit. Ring can report a press both by push and through the plugin's 5-second check of active rings, and when the two came more than 3 seconds apart the press was counted twice (two doorbell notifications, about 6 s apart). A report from the other source (push or check) within 15 seconds of the last one now counts as the same press; a second push, or a new ring found later, still counts. The check also remembers every ring it has seen, so two rings listed at once aren't counted again.
- The log now says how each press was detected, for example "Doorbell pressed on Front Gate (push)" or "(check, ding 123)", and "… is the press already counted" when a second report of the same press is skipped.

## 1.6.1-beta.2 - 2026-12-14

Pre-release of 1.6.1, with the press-once change.

## 1.6.1-beta.1 - 2026-12-14

Pre-release of 1.6.1, with the snapshot change.

## 1.6.0 - 2026-12-13

On the stable ring-client-api 15.0.0 (from 15.0.0-beta.0).

- **ring-client-api 15.0.0**, the library the plugin talks to Ring through:
  - A token renewal that fails for any reason other than Ring rejecting the token (an outage, say) keeps the token and is retried; before, it was thrown away. The plugin keeps retrying such a failure and no longer asks you to sign in again for it. Requests that get no answer are retried after 5 s, then a growing wait of up to 60 s, instead of every 5 s.
  - Shutting down or reconnecting (including the automatic session refresh) now also closes the push connection and stops sign-in retries still waiting. A failed sign-in or location lookup is tried again on the next request instead of being kept.
  - A lock, valve, Beam light mode, siren or alarm mode command that can't be sent to the Ring hub is now reported to the plugin and logged, instead of only in the library (dgreif/ring#1938). A lock then shows its state again at once instead of "Locking…" or "Unlocking…" for 30 s, and the alarm reports the failure at once instead of after waiting for Ring.
  - Cameras are subscribed to doorbell and motion events again each time the push connection is registered with Ring. Ring Indoor Cam (2nd Gen) is recognised. Fewer routine messages in the log.
- A command from HomeKit that Ring or the Ring hub fails now shows Ring's last reported state again at once, for every accessory, as homebridge-ring 15 does: outlets, switches, valves, Beam lights and their light mode, dimmers and fans, base station and keypad brightness, the thermostat's mode and target temperature, the alarm siren, panic buttons, the chime's snooze and nightlight, and a camera's light, siren and in-home doorbell switch. Before, the requested state stayed shown for up to 10 s (the camera light up to 30 s, the in-home doorbell switch until Ring next reported a change). A newer command sent meanwhile is never undone.
- **Alarm:** setting the alarm to Off from HomeKit (the Home app, Siri, or an automation or scene) now sends Ring a disarm even when Ring's mode is already Off, if an alarm is going off (fire, CO, a panic button) or the siren is on, so it can be stopped from HomeKit, as with homebridge-ring. Before, the plugin logged "already disarmed" and sent nothing. If Ring refuses that disarm, the log says so.
- **Ring Intercom Video:** gets the "button pressed" switch back for automations on a press, as every intercom has in homebridge-ring (hidden with `hideDoorbellSwitch`, as on cameras). `hideDeviceIds` also accepts the id homebridge-ring gives it (with `homeKitAccessoryTag` set, ids include the tag, as this plugin's own do).
- **Several Ring locations:** if one location's devices can't be loaded at startup for a reason that may pass (a Ring server error, or no devices within 60 s) while others load, connecting is retried up to 3 times (30 s, 1 min, 2 min), as homebridge-ring retries, so all locations can come up together; cached accessories show "No Response" meanwhile. After that, the locations that load are set up and the failed one waits for a restart, as before. A location that fails for good (Ring finds no alarm hub or bridge for it, say) doesn't hold up the others at all. Ring requests that get no answer at all, or a 504, are retried by ring-client-api itself and end here as the 60 s limit.
- An invalid `hksvLiveViewers` or `motionClearSeconds` in a hand-edited config is logged once at start, with the default used instead.
- New setting `hksvLiveViewers` (HomeKit Secure Video): how many HomeKit devices can watch one camera's live view at once with HKSV on, 1 to 10, 1 by default (as before). Cameras without HKSV allow 10, as homebridge-ring does. When several viewers share a camera, talk-back comes from one viewer at a time (the first to send audio keeps it until its live view ends), so voices aren't mixed into garbled audio; this also applies to cameras without HKSV.
- New setting `motionClearSeconds` (Motion and Doorbell): how long a camera's motion stays on after Ring's last motion alert, 10 to 300 s, 30 by default (as before). Set about 65 for homebridge-ring's timing. With `doorbellPressMotion`, it is also how long a press keeps motion on.
- The npm description and README describe the plugin as building on homebridge-ring and adding HomeKit Secure Video, rather than replacing it.
- werift 0.29.3 (from 0.26.0), the same version ring-client-api 15.0.0 uses, so only one copy is installed. It checks RTP packets more strictly; a live-view or recording packet it can't write or copy is dropped instead of raising an error (none is expected: it has already read them).
- Settings page sign-in: if the settings page's server restarted between sending the 2FA code and entering it, the sign-in now continues as the same device to Ring (dgreif/ring#1941). If Ring accepts the code but its answer has no refresh token, the settings page says so, without "Please check the code and try again".
- Development only: this repository's lockfile unpacks the FFmpeg download (ffmpeg-for-homebridge) with tar 8.1.7 instead of 7.5.23, clearing GitHub's security alerts for tar here. Installs from npm still get the tar version ffmpeg-for-homebridge asks for, until it updates; the plugin itself doesn't use tar.

## 1.5.2 - 2026-12-08

- **Fix:** after a start where Ring couldn't be reached at first, an accessory whose state didn't change once Ring was reached (the Ring Session Refreshed sensor, say) no longer stays "No Response" in the Home app until its state changes or Homebridge restarts.
- The lockfile uses @homebridge/plugin-ui-utils 2.3.1 and cross-spawn 7.1.2 (the requirements in package.json are unchanged).
- Development only: newer homebridge, oxlint, oxlint-tsgolint, minimatch and setup-node; until a package has a stable version, npm's `latest` follows its newest pre-release (publish.yml, shared with the author's other plugins).

## 1.5.1 - 2026-11-29

No change to how the plugin works.

- npm's description of the plugin is worded like the author's other plugins.
- Development only: the tests are TypeScript and run against the sources; the local test Homebridge no longer keeps the Homebridge UI's login file; three leftovers of Homebridge's plugin template are gone.

## 1.5.0 - 2026-11-28

No change to how the plugin works: the compiled code is byte-for-byte the same as 1.4.0's.

- On the author's Homebridge plugin template (which is built on Homebridge's own), like the author's other plugins.
- Development only: the template's TypeScript and lint setup (relative imports now name the compiled `.js` files); `npm run watch` (a local Homebridge that restarts on every change) replaces `npm run dev`.

## 1.4.0 - 2026-11-27

Requires Homebridge 2; nothing else changes in how the plugin works.

- **Requires Homebridge 2** (2.0.0 or later). Homebridge 1.8 is no longer supported; on Homebridge 1, stay on 1.3.8: the Homebridge UI still offers this update, with a warning that it needs Homebridge 2.
- The package's compiled files are in `dist/` instead of `lib/`, built from `src/`; the package now includes a NOTICE file.
- README: Requirements, Development and License sections in the same style as the other plugins.
- Development only: the same checks, lint setup, issue forms and package layout as the author's other plugins (`npm run verify` also checks the settings schema, the README's JSON examples and Homebridge's plugin rules; oxlint 1.95.0); after a stable release, npm's `beta` tag is removed when it points at an older version; CI no longer fails when npm's registry gives a broken answer for a development-only package.

## 1.3.8 - 2026-11-27

No change to how the plugin works.

- npm and Homebridge's plugin search: a description that says what the plugin does (Ring in HomeKit with HomeKit Secure Video recording, one plugin that replaces homebridge-ring), and keywords for Ring doorbells, the alarm, cameras and locks. The README has CI and license badges.

## 1.3.7 - 2026-11-27

No change to how the plugin works.

- README: the log examples use a generic address instead of a real one.
- Development only: a GitHub release without notes takes them from this changelog, and publishing never moves npm's `latest` back to an older version; the linter checks for values that would show as "[object Object]" (no-base-to-string), as in the other plugins; the changelog's headings are consistent.

## 1.3.6 - 2026-11-26

- Settings page: **Generate New Refresh Token** follows Homebridge's theme. Its icon was always black, so it couldn't be seen in the dark theme; it now takes the button's text colour, and the button looks like Homebridge's own secondary buttons instead of a plain blue link. Signing in to Ring works as before.

## 1.3.5 - 2026-11-26

- Without a Ring token the plugin now starts nothing at all, as Homebridge requires: in a child bridge it no longer starts checking the HomeKit connections to the bridge until a token is configured. With a token nothing changes.

## 1.3.4 - 2026-11-26

No change to how the plugin works.

- Development only: the linter again runs ESLint's no-dupe-args and no-octal (through a small local oxlint plugin), so it checks everything the old ESLint setup did; oxlint-tsgolint 7.0.2007 → 7.0.2008.

## 1.3.3 - 2026-11-26

No change to how the plugin works: the compiled code is the same as 1.3.2's (only quote style and line wrapping differ).

- Development only: built with TypeScript 7 (the native compiler) and linted with oxlint instead of TypeScript 6 and ESLint, with the same rules. CI retries npm's package signature check up to 3 times, because npm's registry sometimes answers it with an invalid response.

## 1.3.2 - 2026-11-26

No change to how the plugin works.

- Development only: CI runs the tests on Node 22, 24 and 26 in a single check.

## 1.3.1 - 2026-11-24

No new settings.

- The startup line "HomeKit connections to this bridge" no longer lists HAP-NodeJS's loopback
  proxies (one on 127.0.0.1 for each HomeKit connection, on a new port at every start) as the
  bridge's or a camera's HomeKit ports: it reads "port 46486 ... cameras have ports of their own
  (52103)" rather than "port 33365, 46486 ... (46009, 52103)". The count of connections was
  already right.
- **Restart Bridge Without HomeKit** keeps its count across restarts again: it is saved under the
  bridge's port, which in 1.3.0 included such a proxy port and so changed at every start. Its
  limits (once an hour, no more after 2 restarts in a row that brought no connection) then held
  only within one run; a new run still restarted only after seeing the home hub.

## 1.3.0 - 2026-11-24

One new setting, off by default: **Restart Bridge Without HomeKit**.

- **The log shows the HomeKit connections to the bridge.** As a child bridge on Linux (as on a
  Raspberry Pi), the plugin counts the connections to the bridge's own port every minute (the
  cameras have ports of their own, not counted) and logs them at startup, a home hub's connection
  closing, the bridge having none or some again, and a warning after 10 minutes without any. So
  when the Home app shows the Ring accessories as "No Response" while the log is otherwise
  clean, it tells whether the home hub had lost the bridge. Until a home hub's connection (open 30
  minutes or more) has been seen, a phone's Home app coming and going is logged at debug level
  only, and nothing is warned about. See "The Home app shows the Ring accessories as "No
  Response"" in the README.
- **Restart Bridge Without HomeKit** (`restartBridgeWithoutHomeKitMinutes`, 10 to 1440 minutes; in
  the new "HomeKit Connection" section of the settings): a child bridge that has had no HomeKit
  connection for that long restarts by itself, as restarting it by hand does, so that the home hub
  connects again. Only once a home hub's connection has been seen, not during a recording or live
  view, at most once an hour, and no more after 2 restarts in a row that brought no connection,
  until one comes. Each child bridge keeps its count in `.ring-secure-video-homekit.json` in the
  Homebridge storage folder. On the main bridge the setting is ignored, with a warning.

**Fixes:**

- In a child bridge, **Automatic Ring Session Refresh now really restarts the bridge**. Homebridge
  removes `_bridge` from a plugin's settings in a child bridge, which the plugin went by: since
  1.0.0-beta.5 it always logged that the session would be refreshed at the next Homebridge
  restart instead. Homebridge logs the child bridge ending and starts it again (at once in
  Homebridge 2, after 7 s in 1.8), which is expected.
- **A restarted child bridge now takes the Ring token and force settings from its own block in
  config.json**, as 1.0.0-beta.5 meant to do (for the same reason, it never found its block). It
  no longer takes a Ring block on the main bridge for its own either. With several Ring blocks on
  child bridges, give each a name of its own: a child bridge that can't tell which block is its
  own doesn't restart for the session refresh (it would come back on an old token), and waits for
  the next Homebridge restart, saying so.

## 1.2.4 - 2026-11-23

No new settings, and nothing changes in what the plugin does.

- The donate link also offers GitHub Sponsors (first), next to Buy Me a Coffee: the Homebridge
  UI's heart button and npm list both.

## 1.2.3 - 2026-11-23

No new settings, and nothing changes in what the plugin does.

- The plugin has a donate link (Buy Me a Coffee): the Homebridge UI shows it as a heart button
  on the plugin's card, and npm lists it on the package page.
- Development only: the same security setup as the author's other plugins. SECURITY.md says how
  to report a vulnerability privately (through GitHub). A pull request that adds a dependency
  with a known vulnerability fails, CI checks that every installed package carries the npm
  registry's signature, and `.gitignore` keeps keys, tokens and `.env` files out of the
  repository. The package's author is now "Manuel Zamfir", as for the author's other plugins.

## 1.2.2 - 2026-11-22

No new settings, and nothing changes in what the plugin does.

- Development only: no `any` left anywhere in the plugin's code. The push client's 60 s
  heartbeat (push-receiver-fix) now subclasses ring-client-api's PushReceiver with a typed
  constructor instead of a generic mixin, which TypeScript only allows with `any`; it was the last
  exception to the lint rule.
- Development only: the same release and CI workflows as the author's other plugins. Publishing a GitHub release publishes it to npm (with trusted publishing; the package and its checksum are added to the release); each repository's checks are its `verify`, `test:matrix` and `release:check` scripts.

## 1.2.1 - 2026-11-22

- A failure in a camera's snapshot, stream setup or stream request, or in reading or setting the
  location mode (including re-reading it after a failed change, when Ring can't be reached), is now
  logged instead of becoming an unhandled promise rejection (which Node can treat as a crash).
  Nothing else changes.
- Development only: the same ESLint setup, Dependabot settings and TypeScript version (6.0) as the
  author's other plugins. New tests build every alarm and smart-home accessory type (contact,
  motion, flood/freeze, water, temperature, smoke, CO, panic buttons, outlets, valves, dimmers,
  Beams, Z-Wave switches) on a real HomeKit accessory and check both directions, and one covers
  the failed-mode-change fix above.
- Development only: no more `any` in the plugin's code (apart from the two TypeScript requires in
  push-receiver-fix's mixin). Ring's, HAP's and config.json's values have
  their types (or are checked before use), and lint now refuses `any` here. Typing them showed
  that the HKSV recording resolutions weren't declared in HAP's [width, height, fps] form, and
  that a value Ring leaves out (a sensor without `faulted`, a thermostat without a set point)
  could be handed to HomeKit as undefined; HomeKit now keeps the last value then, as it in effect
  did. Ring's 'disabled' and 'unset' location modes are listed explicitly (shown as Disarmed, as
  before).

## 1.2.0 - 2026-11-22

- Start-up: Ring gets 60 s to send each location's devices. A location Ring never answers no
  longer holds up the others (or the retries) until Homebridge restarts: it is reported, its
  accessories show "No Response", and if no location answers, connecting is retried.
- Start-up: when Ring can't be reached (an error from Ring, or no answer within 30 s, as with no
  network), the Home app shows the Ring accessories as "No Response" until it can, instead of the
  states they had when Homebridge stopped, with controls that did nothing (an alarm that seemed
  to arm).

## 1.1.1 - 2026-11-22

- Thermostat: dragging the temperature sends Ring only the setpoint the slider settles on (after
  0.5 s), not every step along the way.
- Alarm: while a mode change is waiting to be sent or is on its way to Ring, the slider stays on
  the mode chosen instead of moving back, and Night stays Night instead of showing as Home.
- Locks: a lock or unlock that Ring doesn't carry out within 30 s no longer leaves the Home app
  showing "Locking…" or "Unlocking…".
- Motion check: motion Ring sent no notification for because motion was snoozed (or, with
  people-only alerts, because no person was seen) no longer makes the plugin check Ring's history
  every 20 s again.
- Camera light and siren, and chime snooze and nightlight switches: for 10 s after a change, the
  Home app reading the value back gets the value just set, as it already did through updates.
- HKSV: an unused piece of recording state is removed, and the recording stall timeout gets a test.
- README: remove or disable `homebridge-ring` first; Homebridge reporting that the child bridge
  ended during an automatic session refresh is expected.

## 1.1.0 - 2026-11-22

Tested as 1.1.0-beta.1 on a Raspberry Pi 4 with a Ring Video Doorbell 3 Plus and Ring Alarm: motion
and doorbell press recordings, an 86 s live view, the alarm slider. It still uses ring-client-api
15.0.0-beta.0.

- **ring-client-api 15.0.0-beta.0** (from 14.3.0), a beta of the library the plugin talks to Ring
  through:
  - Live view: Ring's keepalive "ping" is answered, so Ring should no longer end a live view
    after about 30 s for lack of an answer (dgreif/ring#1834), and partial ICE candidates are
    accepted.
  - Signing in: an error page from Ring (such as "406 Not Acceptable") is reported as such instead
    of a TypeError, and a Ring answer without a refresh token never replaces a working one.
  - werift 0.26.0 (WebRTC): no longer uses `ip` (a high-severity advisory, with no fix in `ip`)
    or the `@peculiar/asn1-*` packages, whose `private_key_*.js` file names the Homebridge
    verification check reported as suspicious file access. `npm audit` finds no vulnerability.
  - undici 8, which reads Ring's compressed answers on Node 26 by itself; the plugin's own undici
    7 requirement from 1.0.7 is gone.
  - @eneris/push-receiver 4.4.0, which decrypts Google's current push format: the plugin no
    longer replaces it with 4.3.1. It still makes the push client check its connection every
    60 s.
- Node.js 22 needs 22.19 or later (as ring-client-api 15 does); 24 and 26 are unchanged.
- The settings page's sign-in shows Ring's reason when the 2FA step fails, not only "Please check
  the code and try again".

## 1.1.0-beta.1 - 2026-11-22

Pre-release of 1.1.0, with the same changes.

## 1.0.8 - 2026-11-22

- The renewed Ring token is saved to config.json (and the Ring identity to `.ring.json`) the
  same safe way, written with a different call, so the Homebridge verification check no longer
  reports it as a write outside the storage folder.
- The `RING_DEBUG=true` environment variable (from homebridge-ring, for running a test copy of
  the plugin: "TEST " before accessory names and HomeKit ids) is gone; the
  `homeKitAccessoryTag` setting serves the same purpose. Without it set, nothing changes.

## 1.0.7 - 2026-11-22

- Ring push notifications: the connection to Google's push service is checked every 60 s
  instead of every 5 minutes, so one a home router dropped silently is reconnected within about
  2 minutes instead of 10 (dgreif/ring#1810).
- Ring sometimes sends an all-zero placeholder as a notification's snapshot id. It no longer
  holds up the event while loading a snapshot that Ring refuses, and no longer makes a battery
  camera wait 2 s for snapshots with its events (dgreif/ring#1906).
- On Node.js 26, signing in to Ring and renewing the Ring token need undici 7.27.1 or newer:
  ring-client-api 14.3.0 accepts any undici 7.x, and an older one can't read Ring's compressed
  answers on Node 26, so every token renewal fails and Ring devices stop responding
  (dgreif/ring#1876, #1884). The plugin now asks for undici 7.27.1 or newer itself, so npm
  installs pick 7.27.1 or newer. New installs already got a newer one; this guards installs
  that would otherwise reuse an older copy.

## 1.0.6 - 2026-11-22

- New setting `alarmModeChangeDelaySeconds` (Alarm and Location Mode): how long an alarm mode
  chosen in HomeKit must stay unchanged before it is sent to Ring, 0 to 5 s, 1 by default (as
  in 1.0.5). Shorter shows the change in the Home app sooner, but a slow drag of the slider could
  then send a mode passed on the way, such as Away.
- An HKSV recording that ends before HomeKit could be told so (e.g. the Ring call or FFmpeg
  failing or ending before a fragment, or a new recording configuration) now ends with an error,
  so the stream is freed at once; a recording request while recording is off is refused at once.
  Before, Homebridge kept the stream open for up to 12 s and answered "busy" to the next
  recording request, so a second motion or doorbell press in that time wasn't recorded.
- With the `copy` recording codec, recording fragments are cut at keyframes, unless Ring sends
  none for 3 fragment lengths (12 s at HomeKit's usual 4 s). FFmpeg also cut one every fragment
  length, even between keyframes, so when Ring's keyframe came late the next fragment didn't
  start with one, which HomeKit can drop or show garbled.
- Motion from Ring's event history: after a network or DNS outage, motion from during the outage
  no longer counts as new (a clip of an empty doorway). Whether an event is recent is now judged
  by when Ring answered, not when the check started.
- Brightness, fan speed and volume (Ring Alarm devices such as the keypad, and chimes): a level
  set from HomeKit that Ring reports back slightly differently (57 % comes back as 56.99…) or
  not at all no longer hides later changes made at the device or in the Ring app. Ring's level
  is rounded, and a request Ring hasn't reported within 30 s gives way to the level Ring
  reports.
- A switch or other control set from HomeKit that Ring didn't act on (e.g. a switch, outlet or
  valve, the alarm's Siren switch, a panic button, a thermostat) now shows Ring's state again
  10 s after the request, or at Ring's next report after that, instead of staying as requested
  (e.g. the siren shown on while silent). Until Ring reports the request, or for those 10 s,
  Ring's other reports don't flip it back, as they may predate the request.

## 1.0.5 - 2026-11-22

- Changing the Ring Alarm mode from HomeKit sends Ring one command, about 1 s after the last
  request. A slider in a HomeKit app sends a request for every mode it passes (Off to Home passes
  Away), and each one went to Ring as a command: one drag could send dozens, and briefly arm
  Away. Commands go to Ring one at a time, and a mode Ring is already in isn't sent again. A
  command is done once Ring reports the requested mode, and an error is logged only if it doesn't
  (within 5 s of ring-client-api reporting a failure, or 20 s if Ring sends nothing). Before,
  commands overtaking each other were each logged as "Failed to set alarm mode… Sensors may
  require bypass", even when the alarm did change. Afterwards the Home app shows the alarm's
  state as Ring reports it, also when nothing was sent (e.g. Night to Home in the same Ring
  mode), instead of staying at "Arming".

## 1.0.4 - 2026-11-14

- A live view that stops by itself (HomeKit stopped sending for a few seconds, or for about 20 s if
  it never sent anything, or Ring ended the call) is removed from the plugin's list of live views,
  and HomeKit is told it ended. Until HomeKit sent its own stop, which it doesn't always do, the
  live view stayed listed, and with HKSV on (one live view per camera) other viewers could get
  "busy". A stop from HomeKit for such a live view is accepted without an error.
- The Location Mode switch (Ring locations with Modes and no Ring Alarm) answers HomeKit's status
  reads within 2.5 s: as "No Response" if Ring hasn't reported the mode yet (slow or unreachable
  at startup), instead of leaving the read unanswered, which made Homebridge warn that the
  plugin was slow to respond.
- The "camera offline" and "snapshots blocked" pictures load when Homebridge is installed in a
  path with a space or other special characters, or on Windows. The npm package no longer
  contains the settings page's unused `tsconfig.json`.
- A Ring lock that jammed and was then unlocked by hand no longer shows "Locking…" in the Home
  app until it is next locked: a new lock state from Ring now ends any pending target. (Since
  1.0.0-beta.1, which made a jammed lock report a valid target.)
- Without Ring Protect, motion and doorbell presses from a camera that can't take a snapshot
  while recording (on battery, i.e. Ring power mode not set to wired, and a few wired models)
  reach HomeKit about 2 seconds sooner, so recordings and doorbell notifications start earlier.
  The event was held while waiting for a notification with a snapshot, which without Ring
  Protect usually doesn't come. If one does come within 10 s, its snapshot is loaded for later
  requests (such as the Home app tile), not for the notification already sent. Ring's data
  doesn't say whether a camera has Ring Protect, so each camera learns it (again after each
  restart): once a snapshot comes within 2 s of an event, its events wait up to 2 s for one, as
  before, until 3 events in a row bring none.
  Nothing is left waiting afterwards (each event used to leave a listener behind until the next
  snapshot).

## 1.0.3 - 2026-11-14

- README: a doorbell press during a live view (in the Home app, or opened outside the plugin
  through Ring) is now tested to start a recording with `doorbellPressMotion`.
- A live view or recording no longer logs `UNKNOWN MESSAGE` and a message as errors when Ring sends
  `camera_options` (Ring confirming a setting ring-client-api 14.3.0 sends when a video session
  starts, harmless); it is logged at debug. Any other unknown message is still logged as an error.
- "Pruning unused service" log lines include the service and device again (only the first words
  were logged).

## 1.0.2 - 2026-11-14

- The package declares that it publishes accessories over HAP (the `supports-hap` keyword), as
  Homebridge's verification checks require. Nothing else changes.

## 1.0.1 - 2026-11-14

- Node.js 26 is supported (it became an LTS version in October 2026, and Homebridge 2.5 supports
  it); CI tests Node 22, 24 and 26. On Node 26, npm warns that ring-client-api 14.3.0 doesn't list
  Node 26 (`EBADENGINE`); the warning is harmless. Node 22 needs 22.12 or later, as Homebridge
  does.

## 1.0.0 - 2026-11-14

First stable release. Compared with homebridge-ring 14.3.0, it adds HomeKit Secure Video
recording with media profiles (`media`), a separate motion sensor per camera for instant
notifications, motion from Ring's event history when push notifications fail, automatic Ring
session refresh with an optional sensor, an optional recording on doorbell press, Ring Intercom
Video as a camera, and the fixes listed in the betas below. Every homebridge-ring setting is
available with the same name. Tested on a Raspberry Pi 4 (Node 22, Homebridge 2.5) with a Ring
Video Doorbell 3 Plus, Ring Alarm and 21 sensors.

Changes since 1.0.0-beta.7:

**Fixes:**

- A packet on a live view's audio port that isn't valid RTP no longer stops Homebridge (any
  device on the network could send one). Any other error that would have reached rxjs's
  unhandled-error handler (which stops Homebridge) is logged instead; if it ended a stream, such
  as a live view's audio, only that stream stops.
- Ring Intercom Video: a pre-warmed live call that fails no longer stops Homebridge, and the
  recording starts its own call; an unclaimed pre-warmed call is stopped after 20 s without
  stopping a call a recording took meanwhile. Pre-warming happens only with HKSV recording on.
  The check for an active ding runs only for Intercom Video (audio intercoms get dings by push),
  every 5 s instead of 3 s, and a slow check no longer has its answer dropped when the next is
  due.
- A renewed Ring token is saved only into this plugin's platform block. Before, if no block of
  this plugin had the old token (it was changed in the settings meanwhile, or only another
  plugin's block had it, such as homebridge-ring set up with the same token), it was written by
  text replace, possibly into the other plugin's block; now config.json is left as it is, and
  "Could not save a new Ring token" is logged once.
- When Homebridge shuts down, live views, talk-back, recordings and Ring calls are ended and the
  plugin disconnects from Ring, instead of leaving them running until the process exits.
- With `codec` set to `auto` (the default outside `lowPower`), recordings on a PC, Docker, a NAS
  or a Raspberry Pi 5 no longer fail by picking the Raspberry Pi 4 hardware encoder
  (`h264_v4l2m2m`) just because FFmpeg lists it: it is picked only on Linux with a video encoder
  device Homebridge can open, and `h264_videotoolbox` only on a Mac; otherwise `auto` picks
  `libx264`. The check now asks the FFmpeg that records (the one bundled with the plugin, or the
  one set with `ffmpegPath`) instead of a system `ffmpeg`, and gives up after 10 s instead of
  holding recordings if FFmpeg hangs; a check that fails is logged and tried again 5 minutes
  later. FFmpeg is only asked when `auto` has to choose (not with `lowPower` or a set codec).

**Settings form and docs:**

- "Custom FFmpeg Path" is in the settings form again (it was only in the JSON editor), and CI
  now fails if a setting is left out of the form. Settings are grouped by topic, the hide-camera
  settings have descriptions (hiding the camera motion sensor also stops HKSV recordings), and
  the prebuffer setting no longer suggests it adds video from before the motion.
- The README shows the plugin's own icon instead of the "Homebridge x Ring" logo; Ring's logo
  and unused upstream images are removed and no longer in the npm package. The README says which
  setups are tested and which aren't.

**Other:** unused code removed; the encoder check runs FFmpeg once instead of twice.

**Known:** `npm audit --omit=dev` reports one high-severity advisory for `ip`
(GHSA-2p57-rm9w-gvfp), listed against `ip`, `werift` and ring-client-api 14.3.0. It concerns
`ip.isPublic`, which werift doesn't call, so the plugin isn't affected; it goes away with
ring-client-api 15 and the werift 0.26 it uses.

## 1.0.0-beta.7 - 2026-11-14

**Changes in behaviour to check after updating:**

- The flat recording settings are removed: `hksvPerformanceMode`, `cameraVideoCodec`,
  `hksvVideoBitrateKbps`, `hksvVideoMaxBitrateKbps`, `hksvVideoBufferSizeKbps`, `hksvVideoCrf`,
  `hksvVideoPreset`, `hksvVideoKeyframeInterval`, `hksvPrebufferLengthMs`,
  `hksvFragmentLengthMs`, `hksvMaxRecordingSeconds`, `hksvMaxQueuedBytes` and
  `hksvMaxConcurrentRecordings`. Recording is set up only in `media` ("Recording Settings" in
  the plugin settings), which has each of them with the same allowed values
  (`hksvPerformanceMode`'s `balanced`/`rpi`/`quality` become `media.profile`'s
  `adaptive`/`lowPower`/`quality`); the README has a table of what replaces what. A removed
  setting left in a config is ignored, with a warning at start naming it and its replacement:
  move its value if needed, then delete it in the JSON editor. Configs last saved from the
  settings form in beta.6 or earlier usually contain `hksvPerformanceMode` and
  `hksvVideoKeyframeInterval` (the form filled them in), so expect those two warnings. Without `media.profile` the profile is `adaptive`, so a config that only had
  `"hksvPerformanceMode": "rpi"` needs `"media": { "profile": "lowPower" }`.
- The recording log line says `profile=lowPower`, `adaptive` or `quality` instead of
  `mode=rpi`, `balanced` or `quality`.

**Fixes** (from homebridge-ring 15.0.0-beta.0):

- A volume, brightness, dimmer or fan-speed change that Ring rejects no longer crashes
  Homebridge (and with it the plugin's bridge); it is logged, and the value goes back to the last
  level Ring reported, unless a newer change was sent meanwhile (dgreif/ring#1892).
- A Ring mode change (Home, Away, Disarmed) from HomeKit that Ring rejects no longer crashes
  Homebridge; it is logged, and the target goes back to the mode Ring reports. A pending Home (Stay) target is no
  longer overwritten by another mode report before Ring confirms it, and an older request
  failing late no longer undoes a newer one (dgreif/ring#1871).
- A Ring token without its refresh token (from a sign-in response that couldn't be read, seen
  with unsupported Node.js versions) is no longer saved over a working one (which made every
  later start fail until signing in again) or used for reconnecting; the working token is kept,
  and the error is logged once per run (the plugin's side of dgreif/ring#1886).

**Docs:**

- The settings form calls `media` "Recording Settings", "Enable HKSV" is no longer marked
  experimental, and the settings' descriptions carry the Raspberry Pi advice, bitrate ranges,
  verified codecs and each profile's defaults.
- README: a fuller disclaimer, and in "Origin and Attribution" the versions this started from
  and where to report problems.

## 1.0.0-beta.6 - 2026-11-13

**Changes in behaviour to check after updating:**

- Requires Node.js 22 or 24 (Node 20 reached end of life in April 2026) and Homebridge 1.8 or
  later (2.x recommended). Homebridge warns about a plugin whose requirements don't match.

**New:**

- **A doorbell press can start an HKSV recording** (`doorbellPressMotion`, "Doorbell Press Starts
  a Recording", off by default). HomeKit only records when the camera's motion sensor turns on,
  and Ring reports no motion while a live view is open, or before someone who presses and leaves
  at once is noticed. With the setting on, on a Ring doorbell with HKSV on in the plugin
  (`enableHksv`; by default not for doorbells on battery, see `disableHksvOnBattery`), a press
  also turns on the camera's motion for 30 seconds (a press during a live view is not tested
  yet). A press while motion is already on keeps it on, so it stays one recording per visit.
  Notifications and automations on the camera's motion sensor also see it; the separate
  notification sensor doesn't, as a press already gives a doorbell notification. No effect with
  `hideCameraMotionSensor` on.

**Docs:**

- Recording codecs: what each one does and costs, which settings apply to which, and what `auto`
  picks per profile and machine. `copy`, `h264_v4l2m2m` and `libx264` all gave complete,
  fully playing clips on a Raspberry Pi 4 with a Ring Video Doorbell 3 Plus; the exact settings
  are listed, and the Pi recommendation is now the `lowPower` profile with its default, `copy`.
  On a Pi 5 (no hardware encoder), set `copy` or `libx264` rather than relying on `auto` in the
  `adaptive` and `quality` profiles.
- While a live view is open, Ring reports no motion, so no motion recording or notification
  starts then (a running recording carries on until its motion ends).
- "What it adds to homebridge-ring", supported Node.js and Homebridge versions, and a correction
  to the automatic session refresh description: events without a person are left out only when
  the camera alerts for people only.

## 1.0.0-beta.5 - 2026-11-13

**Changes in behaviour to check after updating:**

- Automatic Ring session refresh is on by default. When it runs, a child bridge restarts itself,
  a new `homebridge-ring-secure-video` entry appears in Authorized Client Devices in the Ring app
  (remove the older one), and the identity in `.ring.json` changes, which other Ring plugins in
  the same Homebridge (such as homebridge-ring) also use the next time they sign in from scratch.
  If Ring is set to send no motion alerts in some Modes or on a schedule, set
  `"automaticSessionRefresh": false`.

**New:**

- **Automatic Ring session refresh** (`automaticSessionRefresh`, on by default). Ring can stop
  sending push notifications to the plugin's device identity while the connection to Google's
  push service stays healthy: motion then only arrives late from the event history, and doorbell
  presses not at all. When Ring's event history shows 3 motion events over at least 30 minutes
  that Ring sent no push notification for, and no push notification of any kind arrived in
  between, the plugin does what "Force Ring API Session Refresh" does: a new device identity and
  push registration. A child bridge restarts itself for it; on the main bridge it happens at the
  next Homebridge restart (dropped if a push notification arrives first). At most once a day,
  and no more after 2 refreshes that brought no motion push. Not counted:
  motion while snoozed, and motion without a person when the camera alerts for people only.
  Needs the motion history fallback (on by default). After a refresh the log says "Automatic Ring
  session refresh done", naming the Authorized Client Devices entry to remove.
- **"Ring Session Refreshed" sensor** (`sessionRefreshSensor`, off by default): a contact sensor
  that opens after an automatic session refresh and closes a day later, so the Home app can
  notify you (turn on its notifications; needs a home hub). Needs Automatic Ring Session Refresh.

**Fixes:**

- A child bridge that Homebridge restarted on its own (after a crash, or for the automatic
  refresh) signed in with the Ring token from when Homebridge started, and couldn't save the
  next one; a "Force Ring ..." setting cleared since was on again. It now takes the token and
  the force settings from its block in config.json.
- New Ring tokens are also saved when the platform block in config.json is named
  `"homebridge-ring-secure-video.Ring Secure Video"`; before, they weren't, and the next start
  signed in with an old token.
- README: what to do when Ring's push notifications stop arriving (Troubleshooting).

**Maintenance:** dependency updates (`@homebridge/plugin-ui-utils` 2.3, ajv, globals,
typescript-eslint, concurrently 10), Homebridge 2.5 for development, and newer GitHub Actions for
CI and publishing. `@eneris/push-receiver` stays at 4.3.1 and ring-client-api at 14.3.0;
Dependabot no longer bundles them with other updates. werift stays at 0.22.4 (the version
ring-client-api pins), and Dependabot now ignores it.

## 1.0.0-beta.4 - 2026-11-13

More fixes from the full independent review of 1.0.0-beta.2.

**Changes in behaviour to check after updating:**

- `enableHksv` now means on when it isn't set, as the settings form shows. Configs without it
  (written by hand, or copied from homebridge-ring) now offer HKSV recording: live view allows
  one viewer at a time, and recording starts once turned on for the camera in the Home app. Set
  `"enableHksv": false` to keep the old behaviour.
- `disableHksvOnBattery` now means on when it isn't set, and looks at whether a camera actually
  runs on battery: battery models that are wired (power mode wired in the Ring app), like many
  doorbells, keep HKSV; battery-only cameras don't get it. Configs without the setting therefore
  lose HKSV on battery-only cameras; set `"disableHksvOnBattery": false` to keep it. Configs
  saved by the old settings form have it set to true, so their wired battery doorbells now get
  HKSV.
- Values the old settings form saved stay until removed: a saved `"media": { "profile":
  "adaptive" }` still overrides `"hksvPerformanceMode": "rpi"`, and a saved
  `"hksvVideoBitrateKbps": 3000` still overrides the profile's bitrate. Remove them if you didn't
  choose them.

**Fixes:**

- One device or location that fails to set up no longer stops the others, the alarm included.
  A failed device keeps its HomeKit accessory (rooms and automations stay) but shows "No
  Response"; a location whose devices can't be loaded is logged, and its accessories are kept and
  show "No Response". If
  Ring can't be reached when Homebridge starts (an outage, a server error, a sign-in server
  outage), connecting is retried after 30 s, 1 min, 2 min, ... up to every 10 minutes, with the
  newest sign-in token and without forcing a new Ring registration.
- The motion fallback no longer asks Ring for each camera's event history every 20 s all day
  (about 4,300 requests a day). Once motion events turn out to arrive by push too, it checks every
  5 minutes as a safety net; a motion event no push reported switches back to frequent checks. A
  history event counts as pushed if a motion push had its id or came within 90 s of it. If push
  stops working, it is noticed at the next 5-minute check; a visit found then is only reported if
  it is at most 3 minutes old, so it can be missed. Remembered events are forgotten an hour after
  they leave Ring's history.
- ffmpeg errors no longer end the whole bridge (alarm included): further errors on a process and
  errors on its output are logged, and a talk-back ffmpeg that fails to start is logged and the
  live view is reported to HomeKit as not started.
- A snapshot that can't be refreshed is shown for at most Ring's snapshot lifetime plus 2
  minutes, as in homebridge-ring, rather than indefinitely.
- The settings form no longer fills in a bitrate or media profile that overrode the media
  profile and the older HKSV performance mode.
- README and settings text: the Raspberry Pi section shows the settings verified on a Pi 4
  (`lowPower`, `libx264`, with a Ring Video Doorbell 3 Plus); `copy` and `h264_v4l2m2m` are
  described as not yet verified. Upstream links point to dgreif/ring, and the install commands
  no longer use `--unsafe-perm`.
- Development: GitHub Actions and the publishing npm are pinned to exact versions, the GitHub
  token is kept out of dependency installs, Dependabot is set up, and locked dependencies include
  the available security fixes.

## 1.0.0-beta.3 - 2026-11-13

Fixes from a full independent review of 1.0.0-beta.2.

- A second visit 30–65 s after the first now turns HomeKit motion on again, so it is recorded and
  notified. Ring keeps a motion alert active for 65 s and only reports changes, while the plugin
  turns motion off after 30 s; a new alert in between gave nothing. A repeat of the same alert
  (Ring's follow-up with the snapshot, a resend) is not a new visit, and the event-history
  fallback no longer adds its own "no motion" after 65 s, which could cut a later visit short.
- A media setting the plugin can't use (for example a maximum bitrate below the bitrate, which
  the settings form allows, or a stray key) no longer stops the plugin's bridge from starting
  (which took the alarm down with it). It is ignored with a warning naming it, and the older
  setting or the default is used. Default maximum bitrate and buffer size derived from a high
  bitrate stay within their limits.
- After a forced Ring refresh ("Force Ring Push Credential Refresh" or "Force Ring API Session
  Refresh"), every new Ring token is saved, not only the first; before, the next start
  registered with Ring again. The force settings are cleared once, and a token that can't be
  saved is logged.
- config.json and .ring.json are written to a temporary file and then renamed into place, so a
  power cut or a full disk during a token renewal can't leave them cut short (Homebridge would not
  start). Permissions, group and symlinks are kept; where that can't work (a bind-mounted file,
  a file owned by another user, ...) they are written in place as before.

## 1.0.0-beta.2 - 2026-11-13

- The Homebridge UI shows the plugin as "Ring Secure Video" (was "Homebridge Ring Secure Video"),
  matching its platform name in the settings and the log.
- ring-client-api now runs on the whole of `@eneris/push-receiver` 4.3.1, not only its decrypt
  function, so it also gets 4.3.1's other push client fixes. The plugin puts its 4.3.1 in place of
  ring-client-api's pinned 4.3.0 before ring-client-api loads; if that copy was already loaded, it
  falls back to swapping in 4.3.1's decrypt function as before. The log says at start which one
  was applied, and warns if neither could be.

## 1.0.0-beta.1 - 2026-11-13

First release as `homebridge-ring-secure-video`, continuing trinityhades/homebridge-ring-hksv
15.0.2 (itself based on homebridge-ring 14.3.0 by Dusty Greif).

Known in this beta: complete HomeKit clips have been verified on a Raspberry Pi 4 with
`media.recording.codec` set to `libx264`; clips from the Pi's hardware encoder
(`h264_v4l2m2m`, the `auto` choice there) are not verified yet.

- New package name `homebridge-ring-secure-video`, platform `Ring Secure Video`, continuing
  trinityhades/homebridge-ring-hksv 15.0.2. Ring's Authorized Client Devices list shows the
  plugin as `homebridge-ring-secure-video`.
- CI on every push (lint, build, tests on Node 20, 22 and 24, Homebridge plugin rules, package
  contents) and npm publishing from GitHub releases, which requires release notes, a matching tag
  and a CHANGELOG section for the version. The token-based `publish:beta` and `publish:nightly`
  scripts are removed, so every npm version goes through those checks.
- Without a configuration block the plugin now logs "No configuration found" and stays idle,
  instead of crashing on start (it read a setting before checking that the block exists).
- CI checks that the Homebridge settings form and JSON editor can use `config.schema.json`
  (it compiles, every setting has a title and type, the form layout only names existing
  settings) and that every JSON example in the README is valid configuration. The media
  recording settings get the titles they were missing.
- Fix Ring push notifications being dropped ("could not be decrypted"), so motion and doorbell
  events arrive instantly instead of only through the slower event-history check.
  ring-client-api 14.3.0 pins `@eneris/push-receiver` 4.3.0, which can't parse the header format
  Google now sends; the plugin ships 4.3.1 and uses its decrypt function for that copy.
- Plugin updates no longer force a fresh Ring push registration and API session on the next
  start. Each forced refresh adds a registration with Ring (repeated ones can stop Ring delivering
  notifications) and rotates the identity in `.ring.json`, which other Ring plugins in the same
  Homebridge share. The two "Force Ring ... Refresh" settings remain for manual recovery, and
  their descriptions now explain these effects. `lastKnownPluginVersion` is no longer written.
  If either setting is still on from an earlier version, turn it off.
- Recordings with the Raspberry Pi's hardware encoder (`h264_v4l2m2m`, which `auto` picks when
  FFmpeg has it) no longer fail at start: it gets the numeric profile ID it requires. Recordings
  also write their init segment together with the first fragment (`delay_moov`), so it carries
  the SPS/PPS of encoders that send them late. A complete HomeKit clip from the Pi's hardware
  encoder still needs fixes that follow.
- Recordings use the frame rate and audio format HomeKit asks for: mono AAC-LC at HomeKit's
  sample rate and bitrate, or no audio track when Record Audio is off in the Home app. Before,
  the audio was FFmpeg's default AAC (often stereo at the source rate) whatever HomeKit chose.
  The log shows the chosen format at the start of each recording.
- A recording now starts with the first fragment that begins with a keyframe. Encoders that
  send their SPS/PPS as a separate first sample (the Raspberry Pi's hardware encoder) made FFmpeg
  write a first fragment without one, and HomeKit discards a recording that starts that way.
- The default recording safety cap (`media.recording.maxDurationSeconds`) is 180 seconds instead
  of 60. HomeKit ends a recording itself when motion stops; at 60 seconds the plugin cut off
  normal visits mid-way. Set it explicitly to keep the old value.
- When the plugin ends a recording (the safety cap, the Ring call ending, a stall, the queue
  limit or any other reason), HomeKit now gets a proper end of stream. Before, the end was sent
  as an empty packet that HAP-NodeJS never transmits, so HomeKit waited and timed the stream out
  ("reason=6" in the log). Each fragment is now held until the next one arrives, so the last real
  fragment carries the end marker. When HomeKit ends a recording itself, the held fragment (up to
  one fragment, about 4 s) is not sent.
- New setting `cameraMotionNotificationSensor` (off by default): a separate "<camera> Motion"
  sensor per camera, driven by the same motion events, for motion notifications as soon as Ring
  reports motion. With recording on, the camera's own notifications wait for the hub's clip
  analysis.
- The package no longer lists the upstream author's donation links as its own `funding`; the
  README credits homebridge-ring and homebridge-ring-hksv.
- `homebridge-config-ui-x` (the Homebridge UI) moves from `dependencies` to
  `devDependencies`: the plugin doesn't use it at runtime, so installing the plugin no longer
  pulls in a second copy of the whole UI.
- `rxjs` is now a declared dependency. The plugin imports it directly, but it was only installed
  because ring-client-api and @homebridge/camera-utils depend on it. The same version (7.8.2)
  is used, with no second copy.
- Remove the root `public/` folder and root `index.html` left over from the fork, unused copies
  of the settings page in `homebridge-ui/public/` (which is the one the plugin ships).
- Remove `.swcrc`, an unused swc compiler config inherited from homebridge-ring (the plugin is
  built with `tsc`, and the file described CommonJS output while the package is ESM).

## Earlier releases (as homebridge-ring-hksv)

## 15.0.0

### Major Changes

- Refactor the HKSV media pipeline around managed FFmpeg processes, shared media configuration, fragmented MP4 parsing, and a dedicated recording work queue for more reliable live streams and recordings.
- Add new Ring media ingress and camera source handling to support the updated v15 recording and streaming flow.
- Expand the plugin configuration and schema for the new media pipeline, and add regression coverage for the v15 media behavior.

### Unreleased at the time (homebridge-ring-hksv)

- Add an HKSV recording stall watchdog so motion-triggered FFmpeg processes are stopped if they stop producing fragmented MP4 packets.
- Stop HKSV recording live calls immediately when HomeKit closes a recording stream, and cancel queued recording requests that are already closed before starting FFmpeg. This prevents stale HKSV FFmpeg processes from accumulating after abandoned recording sessions.

## 14.3.9

### Patch Changes

- Keep the optional configuration section in the Homebridge UI always visible so HKSV tuning and advanced options are easier to discover.

## 14.3.8

### Minor Changes

- Add `hksvPerformanceMode` with a Raspberry Pi oriented `rpi` profile, plus `hksvMaxConcurrentRecordings` and `hksvMaxQueuedBytes` safeguards for lower-power systems.
- Expand `cameraVideoCodec` to support `auto`, `copy`, and `h264_v4l2m2m`, allowing HKSV recordings to remux compatible Ring H.264 streams or use hardware acceleration where available.
- Rework the HKSV recording pipeline to use fragmented MP4 parsing and a shared recording work queue to reduce CPU and memory pressure during concurrent recordings.

### Patch Changes

- Update package metadata and dependencies for newer Homebridge and Node.js releases, including `homebridge-config-ui-x`, Node 26 engine support, and package manager `allowScripts` entries.
- Remove the accidentally committed packaged tarball from the repository.

## 14.3.7

### Patch Changes

- Correct the published package version metadata for the `14.3.7` npm release.

## 14.3.6

### Minor Changes

- Add HKSV recording quality controls with `hksvVideoBitrateKbps`, `hksvVideoMaxBitrateKbps`, `hksvVideoBufferSizeKbps`, `hksvVideoCrf`, `hksvVideoPreset`, and `hksvVideoKeyframeInterval`.

### Patch Changes

- Honor HKSV recording duration limits more reliably and improve cleanup of recording sessions and timers.
- Expand the README and config schema guidance for HKSV bitrate tuning and hardware-accelerated recording paths.

## 14.3.5

### Patch Changes

- Prevent lock accessories from reporting invalid `LockTargetState` values when Ring reports a jammed or unknown current state. This removes repeated Homebridge warnings while preserving the correct current lock state in HomeKit.

## 14.3.4

### Patch Changes

- Fix Homebridge platform discovery by using the current platform registration API and explicit package entry metadata. This addresses installs where the plugin appeared in Homebridge UI but Homebridge could not resolve the `Homebridge Ring HKSV` platform during boot.

### Minor Changes

- Add `homeKitAccessoryTag` to append a custom tag to Ring accessory names and generated HomeKit identities. This helps expose the same physical camera/accessory as a distinct HomeKit device for debugging or multi-home testing.

## 14.3.2

### Main Changes

- [`b9dbe7e`](https://github.com/dgreif/ring/commit/b9dbe7e) Thanks [@dgreif](https://github.com/dgreif)! - This is the first version of homebridge-ring-hksv, which is a fork of homebridge-ring with support for HomeKit Secure Video (HKSV). 

# homebridge-ring

## 14.3.0

### Minor Changes

- [#1706](https://github.com/dgreif/ring/pull/1706) [`8381520`](https://github.com/dgreif/ring/commit/8381520f86d7d7813f670e3887b43d92542f0a41) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add support for Ring Chime Pro nightlight

- [#1705](https://github.com/dgreif/ring/pull/1705) [`5360c16`](https://github.com/dgreif/ring/commit/5360c16f91d8680a20e68b2dd28e63cc0108c241) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Block streaming from cameras based on location mode settings. This may prevent you from streaming in cases where you could previously stream in HomeKit but not the Ring app.

- [#1707](https://github.com/dgreif/ring/pull/1707) [`5a8c844`](https://github.com/dgreif/ring/commit/5a8c844ffe4adc39e8a517628b26611fac36ef0a) Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - Add support for Kidde Ring Smoke + CO Alarm device (comp.bluejay.sensor_bluejay_wsc). Note, this has not been tested and may not be working yet.

### Patch Changes

- [`875f024`](https://github.com/dgreif/ring/commit/875f024c5f27c55785d7250bc78eff0fda0a4aa9) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`8381520`](https://github.com/dgreif/ring/commit/8381520f86d7d7813f670e3887b43d92542f0a41), [`875f024`](https://github.com/dgreif/ring/commit/875f024c5f27c55785d7250bc78eff0fda0a4aa9), [`5360c16`](https://github.com/dgreif/ring/commit/5360c16f91d8680a20e68b2dd28e63cc0108c241), [`5a8c844`](https://github.com/dgreif/ring/commit/5a8c844ffe4adc39e8a517628b26611fac36ef0a)]:
  - ring-client-api@14.3.0

## 14.2.0

### Minor Changes

- [`56ecd51`](https://github.com/dgreif/ring/commit/56ecd5101e03d6baa92df77af2f13ce5e662d4c4) Thanks [@majd](https://github.com/majd)! - Add basic support for Ring Intercom Video (ding notifications, but no video/audio streaming)

### Patch Changes

- [`32030b4`](https://github.com/dgreif/ring/commit/32030b425cef31c536f6aaae7f8954eec3937abf) Thanks [@dgreif](https://github.com/dgreif)! - Updated dependencies

- Updated dependencies [[`56ecd51`](https://github.com/dgreif/ring/commit/56ecd5101e03d6baa92df77af2f13ce5e662d4c4), [`32030b4`](https://github.com/dgreif/ring/commit/32030b425cef31c536f6aaae7f8954eec3937abf)]:
  - ring-client-api@14.2.0

## 14.1.0

### Minor Changes

- [`c1a519f`](https://github.com/dgreif/ring/commit/c1a519f4ff24e3dbd5455a4e8edd5c0a3bb37110) Thanks [@dgreif](https://github.com/dgreif)! - Allow Node.js 24 as supported engine

### Patch Changes

- [`406abf1`](https://github.com/dgreif/ring/commit/406abf154fd20a439431b1ed78409d8bcf679b9a) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`c1a519f`](https://github.com/dgreif/ring/commit/c1a519f4ff24e3dbd5455a4e8edd5c0a3bb37110), [`406abf1`](https://github.com/dgreif/ring/commit/406abf154fd20a439431b1ed78409d8bcf679b9a)]:
  - ring-client-api@14.1.0

## 14.0.1

### Patch Changes

- [`dde2a6d`](https://github.com/dgreif/ring/commit/dde2a6d14b078145218b5c1dab305e4573bb36cd) Thanks [@dgreif](https://github.com/dgreif)! - Properly load snapshot placeholder images in all environments. Fixes #1610

- Updated dependencies []:
  - ring-client-api@14.0.1

## 14.0.0

### Major Changes

- [`8a980f7`](https://github.com/dgreif/ring/commit/8a980f7e8ce736378582f5b4447ebc7f60b44226) Thanks [@dgreif](https://github.com/dgreif)! - Removed bridged cameras. If you already had `unbridgeCameras: true` in your config, this change will not affect you. For those who were still using bridged cameras, you will need to manually add each camera to HomeKit after upgrading. This change allows us to stop requiring special builds of ffmpeg and should make video streaming more reliable. Unbridge cameras are also avoid blocking the whole bridge while waiting for requests (e.g. Snapshot), which leads to a better overall experience. After updating, you can delete the `unbridgeCameras` option from your config.

- [`0884bcb`](https://github.com/dgreif/ring/commit/0884bcb921c2a7de8f194f578f5c2972c9d523bb) Thanks [@dgreif](https://github.com/dgreif)! - Drop Node 18 support since it has reached end of life

- [#1550](https://github.com/dgreif/ring/pull/1550) [`5bd6bf7`](https://github.com/dgreif/ring/commit/5bd6bf7d6caeb2a8fb6bb9e0b2df260dec434b4f) Thanks [@dgreif](https://github.com/dgreif)! - Converted project to ESM. This should not impact homebridge-ring, but will require any other projects using ring-client-api to also use ESM in order to use the latest version.

### Minor Changes

- [`725fafd`](https://github.com/dgreif/ring/commit/725fafd639b3a05b3d3bbf03e0c1b2a40e53ea5d) Thanks [@dgreif](https://github.com/dgreif)! - Avoid snapshots while recording for doorbell_graham_cracker. This should allow notifications to work on these devices in homebridge.

- [`6bfcc7a`](https://github.com/dgreif/ring/commit/6bfcc7aaa07df244c208157683601e1d4e72369b) Thanks [@tsightler](https://github.com/tsightler)! - Simplified handling of Opus audio packets, which should lead to better audio when streaming

- [`cbc7147`](https://github.com/dgreif/ring/commit/cbc7147616f7603ba0b8c923b98efffcf3ab3730) Thanks [@hkoci](https://github.com/hkoci)! - Add support for Battery Video Doorbell Pro and Battery Video Doorbell Plus

### Patch Changes

- [`8bcafca`](https://github.com/dgreif/ring/commit/8bcafcad92a8326a35c65b5e4a25f028f11b9af3) Thanks [@dgreif](https://github.com/dgreif)! - Use undici for all websocket connections. This fixes https://github.com/dgreif/ring/issues/1605 where websockets were failing to connect for alarms and light hubs. It also allows us to drop the socket.io client, which was a very outdated dependency.

- [`62fde87`](https://github.com/dgreif/ring/commit/62fde872d796de165869fc2319303257a17f2c1e) Thanks [@dgreif](https://github.com/dgreif)! - Update Dependencies

- [`10c1639`](https://github.com/dgreif/ring/commit/10c1639b093f5be9bf2b007b8bdc6a65f645a50f) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`725fafd`](https://github.com/dgreif/ring/commit/725fafd639b3a05b3d3bbf03e0c1b2a40e53ea5d), [`0884bcb`](https://github.com/dgreif/ring/commit/0884bcb921c2a7de8f194f578f5c2972c9d523bb), [`8bcafca`](https://github.com/dgreif/ring/commit/8bcafcad92a8326a35c65b5e4a25f028f11b9af3), [`cbc7147`](https://github.com/dgreif/ring/commit/cbc7147616f7603ba0b8c923b98efffcf3ab3730), [`5bd6bf7`](https://github.com/dgreif/ring/commit/5bd6bf7d6caeb2a8fb6bb9e0b2df260dec434b4f), [`433169f`](https://github.com/dgreif/ring/commit/433169f3b356f91fdc3446a994b026fb268a3102), [`62fde87`](https://github.com/dgreif/ring/commit/62fde872d796de165869fc2319303257a17f2c1e), [`10c1639`](https://github.com/dgreif/ring/commit/10c1639b093f5be9bf2b007b8bdc6a65f645a50f)]:
  - ring-client-api@14.0.0

## 13.2.1

### Patch Changes

- [#1532](https://github.com/dgreif/ring/pull/1532) [`209f13e`](https://github.com/dgreif/ring/commit/209f13ead4707dad6e478578a81d6623b0642776) Thanks [@tsightler](https://github.com/tsightler)! - Increase keepalive and adjust connection pooling, which will hopefully result in more stable fetch requests

- [`a480048`](https://github.com/dgreif/ring/commit/a480048f4a4adca1cac9516bf2b2c1be62a59868) Thanks [@tsightler](https://github.com/tsightler)! - Handle errors when connecting to push notification service

- [`a36c7d9`](https://github.com/dgreif/ring/commit/a36c7d93ea74c495073032484324778e5915a2d5) Thanks [@dgreif](https://github.com/dgreif)! - Mark homebridge-ring as compatible with Homebridge v2 Beta

- Updated dependencies [[`209f13e`](https://github.com/dgreif/ring/commit/209f13ead4707dad6e478578a81d6623b0642776), [`a480048`](https://github.com/dgreif/ring/commit/a480048f4a4adca1cac9516bf2b2c1be62a59868)]:
  - ring-client-api@13.2.1

## 13.2.0

### Minor Changes

- [`2df3073`](https://github.com/dgreif/ring/commit/2df307381f020bf494f7e436b3d1cb0bc6748a37) Thanks [@dgreif](https://github.com/dgreif)! - Add support for Node 22

- [`abd5e98`](https://github.com/dgreif/ring/commit/abd5e9880df08bcd2f3ed27b3c1c0b679e74f12a) Thanks [@dgreif](https://github.com/dgreif)! - Updated build target from ES2021 to ES2022. ES2022 is fully supported by Node 18, which is the current minimum supported version.

### Patch Changes

- [`cef247b`](https://github.com/dgreif/ring/commit/cef247b947a52384a592ff9574340c3c6c2c5616) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- [`b73687b`](https://github.com/dgreif/ring/commit/b73687be34260be7bf4cf00ebc9b7f19fb3957bd) Thanks [@dgreif](https://github.com/dgreif)! - Ignore unused camera messages

- [`d0baee3`](https://github.com/dgreif/ring/commit/d0baee3250d5ec1b82c84286688b71c60b7a5639) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- [`2afef6f`](https://github.com/dgreif/ring/commit/2afef6f923db39f6392ca460be99d6702c0b1a07) Thanks [@dgreif](https://github.com/dgreif)! - Use `provenance` when publishing to npm

- [`20abf95`](https://github.com/dgreif/ring/commit/20abf95b1e49e13c899f8bad54b686b3a12ca566) Thanks [@dgreif](https://github.com/dgreif)! - Fix homebridge ui

- [`306f76d`](https://github.com/dgreif/ring/commit/306f76d6fd2eef1831330e04792a244a51a2fb86) Thanks [@dgreif](https://github.com/dgreif)! - Updated dependencies

- [`1fe3043`](https://github.com/dgreif/ring/commit/1fe30435520c1f0c3aed526e8117da2031ce2760) Thanks [@tsightler](https://github.com/tsightler)! - Improve fetch error messages

- [`f97c496`](https://github.com/dgreif/ring/commit/f97c496f8334475a3db729761609a2d313aaf5e5) Thanks [@dgreif](https://github.com/dgreif)! - Use beta version of @homebridge/camera-utils, which includes an updated version of ffmpeg

- Updated dependencies [[`cef247b`](https://github.com/dgreif/ring/commit/cef247b947a52384a592ff9574340c3c6c2c5616), [`b73687b`](https://github.com/dgreif/ring/commit/b73687be34260be7bf4cf00ebc9b7f19fb3957bd), [`d0baee3`](https://github.com/dgreif/ring/commit/d0baee3250d5ec1b82c84286688b71c60b7a5639), [`2afef6f`](https://github.com/dgreif/ring/commit/2afef6f923db39f6392ca460be99d6702c0b1a07), [`2df3073`](https://github.com/dgreif/ring/commit/2df307381f020bf494f7e436b3d1cb0bc6748a37), [`306f76d`](https://github.com/dgreif/ring/commit/306f76d6fd2eef1831330e04792a244a51a2fb86), [`abd5e98`](https://github.com/dgreif/ring/commit/abd5e9880df08bcd2f3ed27b3c1c0b679e74f12a), [`1fe3043`](https://github.com/dgreif/ring/commit/1fe30435520c1f0c3aed526e8117da2031ce2760), [`f97c496`](https://github.com/dgreif/ring/commit/f97c496f8334475a3db729761609a2d313aaf5e5)]:
  - ring-client-api@13.2.0

## 13.1.0

### Minor Changes

- [`1a1ee4b`](https://github.com/dgreif/ring/commit/1a1ee4b7fe44ead78577ff22d2d13b9133c9737b) Thanks [@dgreif](https://github.com/dgreif)! - Add support for water valves. Note, these have not been tested extensively so please let us know if you run into issues.

### Patch Changes

- [`2f5d646`](https://github.com/dgreif/ring/commit/2f5d646471abcae2e20a3929aab44e292e67d9ab) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`1a1ee4b`](https://github.com/dgreif/ring/commit/1a1ee4b7fe44ead78577ff22d2d13b9133c9737b), [`2f5d646`](https://github.com/dgreif/ring/commit/2f5d646471abcae2e20a3929aab44e292e67d9ab)]:
  - ring-client-api@13.1.0

## 13.0.1

### Patch Changes

- [`cf08a3e`](https://github.com/dgreif/ring/commit/cf08a3e07b5e550bcddfc789fbaa72050a4a0311) Thanks [@dgreif](https://github.com/dgreif)! - Update push-receiver, which should lead to more reliable push notification handling

- [`1552181`](https://github.com/dgreif/ring/commit/1552181b47d9f9dba031c3a592591f90369a7970) Thanks [@dgreif](https://github.com/dgreif)! - Set panic button names in such a way that they are properly reflected in the Home app. Note, this only impacts users who have the `showPanicButtons` option enabled. These users will likely see a new warning about "Configured Name" not being a supported characteristic of "Switch", which can be ignored.

- Updated dependencies [[`cf08a3e`](https://github.com/dgreif/ring/commit/cf08a3e07b5e550bcddfc789fbaa72050a4a0311)]:
  - ring-client-api@13.0.1

## 13.0.0

### Major Changes

- [`cc2f0b7`](https://github.com/dgreif/ring/commit/cc2f0b743a5927e1a9e4c5797ee6bc08bef9ffe7) Thanks [@tsightler](https://github.com/tsightler)! - Updated to new push notification interface. This will change the shape of push notifications for projects which manually consume push notifications, but should not impact homebridge-ring users. If your push notifications for cameras (motion events, dings, etc) do not work after updating, please reboot and try again, then see https://github.com/dgreif/ring/wiki/Notification-Troubleshooting if issues continue.

### Minor Changes

- [`36461a1`](https://github.com/dgreif/ring/commit/36461a10719a044a42284d92ab7ea87623ff8e99) Thanks [@dgreif](https://github.com/dgreif)! - Switched to using the native version of `fetch` from Node.js. This allows us to remove `got` as a dependency. This will break any users on Node 16 or older, though those versions have not been officially supported for some time.

### Patch Changes

- [`f0766c1`](https://github.com/dgreif/ring/commit/f0766c1588eccddf5a0dabe35665e97172cc0ad6) Thanks [@donavanbecker](https://github.com/donavanbecker)! - Fixes for HAP-NodeJS v1.0.0, which should pave the way for the upcoming Homebridge 2.0.0 release.

- [`dd78e50`](https://github.com/dgreif/ring/commit/dd78e503670743d6d836868742a0b724edf75113) Thanks [@dgreif](https://github.com/dgreif)! - Updated dependencies

- [`c8aab5a`](https://github.com/dgreif/ring/commit/c8aab5a7753d241de4bde66fd7d353e174b48ca6) Thanks [@dgreif](https://github.com/dgreif)! - Add deprecation warning for bridged cameras. Only unbridged cameras will be supported in the next major release.

- Updated dependencies [[`dd78e50`](https://github.com/dgreif/ring/commit/dd78e503670743d6d836868742a0b724edf75113), [`cc2f0b7`](https://github.com/dgreif/ring/commit/cc2f0b743a5927e1a9e4c5797ee6bc08bef9ffe7), [`36461a1`](https://github.com/dgreif/ring/commit/36461a10719a044a42284d92ab7ea87623ff8e99)]:
  - ring-client-api@13.0.0

## 12.1.1

### Patch Changes

- [#1433](https://github.com/dgreif/ring/pull/1433) [`d3fe3de`](https://github.com/dgreif/ring/commit/d3fe3dea334dd271ef8862ef8e1e0130f68cf38a) Thanks [@tsightler](https://github.com/tsightler)! - Update app API endpoint to fix socket connection issues

- Updated dependencies [[`d3fe3de`](https://github.com/dgreif/ring/commit/d3fe3dea334dd271ef8862ef8e1e0130f68cf38a)]:
  - ring-client-api@12.1.1

## 12.1.0

### Minor Changes

- [`7354a21`](https://github.com/dgreif/ring/commit/7354a21e23a75ba7b7f2e67098bf0816c75c3c42) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

### Patch Changes

- Updated dependencies [[`7354a21`](https://github.com/dgreif/ring/commit/7354a21e23a75ba7b7f2e67098bf0816c75c3c42)]:
  - ring-client-api@12.1.0

## 12.0.1

### Patch Changes

- [`3604f30`](https://github.com/dgreif/ring/commit/3604f30b272f97968fd0f73368de720e33991555) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- [#1307](https://github.com/dgreif/ring/pull/1307) [`c197ad1`](https://github.com/dgreif/ring/commit/c197ad14b106bbfaf9080112296a0ffd9136ec84) Thanks [@tsightler](https://github.com/tsightler)! - Update Opus processing to handle all possible bitrates and packet lengths which should fix audio issues over LTE/5G
  Minor tweaks to AAC-ELD processing for slightly improved audio
- Updated dependencies [[`3604f30`](https://github.com/dgreif/ring/commit/3604f30b272f97968fd0f73368de720e33991555)]:
  - ring-client-api@12.0.1

## 12.0.0

### Breaking Changes

- Dropped Node 16 support. Node 18 is the current LTS, so please upgrade to Node 18 or Node 20. Note, Node 16 may still work after this update, but will likely break without warning in future updates.

### Patch Changes

- Fixed streaming for all camera models by switching to a new streaming API from Ring
- Fixed 2-way audio and improve 2-way audio quality
- Refactored the Homebridge UI to use vanilla JS, shrinking the npm package size
- Updated dependencies

A huge thank you to @tsightler who did all the discovery and refactor work for streaming and 2-way audio!

## 12.0.0-beta.4

### Patch Changes

- [#1299](https://github.com/dgreif/ring/pull/1299) [`d6a5414`](https://github.com/dgreif/ring/commit/d6a54146370450240d4efcb3f0343227f899c719) Thanks [@tsightler](https://github.com/tsightler)! - Improve 2-way audio quality in homebridge

- Updated dependencies []:
  - ring-client-api@12.0.0-beta.4

## 12.0.0-beta.3

### Patch Changes

- [`bac6b96`](https://github.com/dgreif/ring/commit/bac6b96e1d6b5f115d6c1f67735fd122e32e7311) Thanks [@dgreif](https://github.com/dgreif)! - Wait 30 seconds (instead of 5 seconds) before fetching remote camera status after light is toggled in HomeKit. This may help with issues where camera lights appear to toggle back to old state shortly after turning them on/off.

- [`7d198b8`](https://github.com/dgreif/ring/commit/7d198b87ce03531fb75276eac2d89e2af2be4c23) Thanks [@dgreif](https://github.com/dgreif)! - Temporary fix for 2-way audio. This pins werift to an older version while we look into bug fixes. Thanks to @tsightler for debugging and pursuing a real fix!

- [`7b9fbec`](https://github.com/dgreif/ring/commit/7b9fbec0950b72f310cecd93a052800e6b7efe36) Thanks [@dgreif](https://github.com/dgreif)! - Switched from a React-based UI to a simple JS UI for the homebridge-ring plugin UI. This should reduce the package size and simplify development. No visual changes should be noticiable in the UI.

- Updated dependencies [[`d54168d`](https://github.com/dgreif/ring/commit/d54168dac5f0aa06b50ef805eca98785cb513f83)]:
  - ring-client-api@12.0.0-beta.3

## 12.0.0-beta.2

### Patch Changes

- [`02304ba`](https://github.com/dgreif/ring/commit/02304ba6f41e2e8311d152c104c9256bacf87b8c) Thanks [@dgreif](https://github.com/dgreif)! - Another attempt at fixing pvtsutils version

- Updated dependencies [[`02304ba`](https://github.com/dgreif/ring/commit/02304ba6f41e2e8311d152c104c9256bacf87b8c)]:
  - ring-client-api@12.0.0-beta.2

## 12.0.0-beta.1

### Patch Changes

- [`2c8ce6f`](https://github.com/dgreif/ring/commit/2c8ce6f31e53aaf797e4b49e1c11dda82837560d) Thanks [@dgreif](https://github.com/dgreif)! - Pin pvtsutils to 1.3.2 to fix `RangeError: offset is out of bounds` error

- Updated dependencies [[`2c8ce6f`](https://github.com/dgreif/ring/commit/2c8ce6f31e53aaf797e4b49e1c11dda82837560d)]:
  - ring-client-api@12.0.0-beta.1

## 12.0.0-beta.0

### Major Changes

- [`9e4f04a`](https://github.com/dgreif/ring/commit/9e4f04ae88b6fa53700bf75bc670e78553f78419) Thanks [@dgreif](https://github.com/dgreif)! - Drop Node 16 support. Node 18 is the current LTS, so please upgrade to Node 18 or Node 20. Note, Node 16 may still work after this update, but will likely break without warning in future updates.

### Patch Changes

- Updated dependencies [[`fa6d3b9`](https://github.com/dgreif/ring/commit/fa6d3b996592f2b22219fb9f5610c957bbce1423), [`9e4f04a`](https://github.com/dgreif/ring/commit/9e4f04ae88b6fa53700bf75bc670e78553f78419)]:
  - ring-client-api@12.0.0-beta.0

## 11.8.1

### Patch Changes

- [`b39157e`](https://github.com/dgreif/ring/commit/b39157ee8e079d053946f87b737e1264e3ab92b2) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`b39157e`](https://github.com/dgreif/ring/commit/b39157ee8e079d053946f87b737e1264e3ab92b2)]:
  - ring-client-api@11.8.1

## 11.8.0

### Minor Changes

- [`906225c`](https://github.com/dgreif/ring/commit/906225c4b6e4aecab76fb0d4782b502fee7aca29) Thanks [@dgreif](https://github.com/dgreif)! - Embed hardware id in the refresh token string. This should prevent a second device from being created in Ring Control Center. For this to take effect, please follow the instructions in https://github.com/dgreif/ring/wiki/Notification-Troubleshooting

- [`36cdb0b`](https://github.com/dgreif/ring/commit/36cdb0bc21fab6bf24a2772ff9fcbe3d1315bfe2) Thanks [@dgreif](https://github.com/dgreif)! - Embed push notification credentials in the refresh token. This should allow push notifications to work across restarts and continue working past 24 hours in regions with data residency restrictions.

- [`96bbf54`](https://github.com/dgreif/ring/commit/96bbf54a7c03a8a14c794a7756af4d270efa30f5) Thanks [@dgreif](https://github.com/dgreif)! - Allow Node.js 20

### Patch Changes

- [`da963fd`](https://github.com/dgreif/ring/commit/da963fd69dd294d69da9764869ae4e9886dcccd0) Thanks [@dgreif](https://github.com/dgreif)! - Remove forced session creation on startup. This should fix issues where notifications stop working immediately after a restart.

- Updated dependencies [[`da963fd`](https://github.com/dgreif/ring/commit/da963fd69dd294d69da9764869ae4e9886dcccd0), [`906225c`](https://github.com/dgreif/ring/commit/906225c4b6e4aecab76fb0d4782b502fee7aca29), [`36cdb0b`](https://github.com/dgreif/ring/commit/36cdb0bc21fab6bf24a2772ff9fcbe3d1315bfe2), [`96bbf54`](https://github.com/dgreif/ring/commit/96bbf54a7c03a8a14c794a7756af4d270efa30f5)]:
  - ring-client-api@11.8.0

## 11.8.0-beta.0

### Minor Changes

- [`906225c`](https://github.com/dgreif/ring/commit/906225c4b6e4aecab76fb0d4782b502fee7aca29) Thanks [@dgreif](https://github.com/dgreif)! - Embed hardware id in the refresh token string. This should prevent a second device from being created in Ring Control Center. For this to take effect, please follow the instructions in https://github.com/dgreif/ring/wiki/Notification-Troubleshooting

- [`36cdb0b`](https://github.com/dgreif/ring/commit/36cdb0bc21fab6bf24a2772ff9fcbe3d1315bfe2) Thanks [@dgreif](https://github.com/dgreif)! - Embed push notification credentials in the refresh token. This should allow push notifications to work across restarts and continue working past 24 hours in regions with data residency restrictions.

- [`96bbf54`](https://github.com/dgreif/ring/commit/96bbf54a7c03a8a14c794a7756af4d270efa30f5) Thanks [@dgreif](https://github.com/dgreif)! - Allow Node.js 20

### Patch Changes

- [`da963fd`](https://github.com/dgreif/ring/commit/da963fd69dd294d69da9764869ae4e9886dcccd0) Thanks [@dgreif](https://github.com/dgreif)! - Remove forced session creation on startup. This should fix issues where notifications stop working immediately after a restart.

- Updated dependencies [[`da963fd`](https://github.com/dgreif/ring/commit/da963fd69dd294d69da9764869ae4e9886dcccd0), [`906225c`](https://github.com/dgreif/ring/commit/906225c4b6e4aecab76fb0d4782b502fee7aca29), [`36cdb0b`](https://github.com/dgreif/ring/commit/36cdb0bc21fab6bf24a2772ff9fcbe3d1315bfe2), [`96bbf54`](https://github.com/dgreif/ring/commit/96bbf54a7c03a8a14c794a7756af4d270efa30f5)]:
  - ring-client-api@11.8.0-beta.0

## 11.7.7

### Patch Changes

- [`f3e66fd`](https://github.com/dgreif/ring/commit/f3e66fdbeb960a9ba35ff26289a054c537bac890) Thanks [@dgreif](https://github.com/dgreif)! - Subscribe to ding/motion events every time the user session is refreshed. This currently happens every 12 hours. This is an attempt to fix motion/ding notifications after restarting, but I am unable to reproduce the issue and verify this change fixes it.

- [`b9881a7`](https://github.com/dgreif/ring/commit/b9881a7b5ed6684bf6dc0464354af7acf1cc77ea) Thanks [@dgreif](https://github.com/dgreif)! - Prevent a duplicate device named "Device name not found" from being created when logging into homebridge with the homebridge ui.

- Updated dependencies [[`f3e66fd`](https://github.com/dgreif/ring/commit/f3e66fdbeb960a9ba35ff26289a054c537bac890), [`af7f44e`](https://github.com/dgreif/ring/commit/af7f44e5f1f97274a8902063b621bde1e94bd08f)]:
  - ring-client-api@11.7.7

## 11.7.6

### Patch Changes

- [`8ef4c15`](https://github.com/dgreif/ring/commit/8ef4c15cda4501e60a5ba4a104495ef5013ee92f) Thanks [@dgreif](https://github.com/dgreif)! - Recreate the session every 12 hours. This is intended to fix an ongoing issue with Push Notifications for users outside the US. We believe Ring is deleting session data after ~24 hours for Data Residency reasons, and that recreating the session periodically should allow notifications to work indefinitely. Note, this has not been verified to fix the issue yet. See https://github.com/dgreif/ring/issues/1218 for more details.

- [`f2e59aa`](https://github.com/dgreif/ring/commit/f2e59aa27a266c38c20b9ecdc2aa1e0184fb9cae) Thanks [@dgreif](https://github.com/dgreif)! - Update location id placeholder in the homebridge ui to reflect the expected format. Closes #1177

- Updated dependencies [[`8ef4c15`](https://github.com/dgreif/ring/commit/8ef4c15cda4501e60a5ba4a104495ef5013ee92f)]:
  - ring-client-api@11.7.6

## 11.7.5

### Patch Changes

- [`5a69b5d`](https://github.com/dgreif/ring/commit/5a69b5df155a906f0ae8b62104177f591d7e7814) Thanks [@dgreif](https://github.com/dgreif)! - Add user agent to auth request headers, which should fix 406 auth errors

- Updated dependencies [[`5a69b5d`](https://github.com/dgreif/ring/commit/5a69b5df155a906f0ae8b62104177f591d7e7814)]:
  - ring-client-api@11.7.5

## 11.7.4

### Patch Changes

- [`8d19bdc`](https://github.com/dgreif/ring/commit/8d19bdc4b1fc609561788c47c2eaffda6e48b0ef) Thanks [@dgreif](https://github.com/dgreif)! - For battery cameras, wait up to 2 seconds for snapshot to be avaliable after a montion/ding event. These events often trigger an immediate notification without the snapshot uuid, quickly followed by a similar notification including the uuid. This new wait period should more consisitently provide a snapshot image for montion/ding notifications in HomeKit

- [`28b68cb`](https://github.com/dgreif/ring/commit/28b68cb20fb03c9b1f468aab0602cbf462eeb299) Thanks [@dgreif](https://github.com/dgreif)! - Clean snapshot uuid before requesting image

- Updated dependencies [[`28b68cb`](https://github.com/dgreif/ring/commit/28b68cb20fb03c9b1f468aab0602cbf462eeb299)]:
  - ring-client-api@11.7.4

## 11.7.3

### Patch Changes

- [`ede65a3`](https://github.com/dgreif/ring/commit/ede65a3dbe92b3562a0cf973cb6225999560c2e7) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`ede65a3`](https://github.com/dgreif/ring/commit/ede65a3dbe92b3562a0cf973cb6225999560c2e7)]:
  - ring-client-api@11.7.3

## 11.7.2

### Patch Changes

- [`0fa5a87`](https://github.com/dgreif/ring/commit/0fa5a8786fe3f4dd8dd1ebaaf5e930555419e998) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- [`d2b867c`](https://github.com/dgreif/ring/commit/d2b867cf7b518689fff413e1828bc77c467dcb67) Thanks [@dgreif](https://github.com/dgreif)! - Handle codec negotiation failure errors

- Updated dependencies [[`85e2901`](https://github.com/dgreif/ring/commit/85e2901268a1d21b1ebb76790336b30ccb181041), [`0fa5a87`](https://github.com/dgreif/ring/commit/0fa5a8786fe3f4dd8dd1ebaaf5e930555419e998), [`d2b867c`](https://github.com/dgreif/ring/commit/d2b867cf7b518689fff413e1828bc77c467dcb67)]:
  - ring-client-api@11.7.2

## 11.7.1

### Patch Changes

- [`40559b8`](https://github.com/dgreif/ring/commit/40559b874740858cbb8bfd85125b7bf07680be2d) Thanks [@dgreif](https://github.com/dgreif)! - Update info (eg battery level) for intercom when viewed in Home app

- [`4d86e1d`](https://github.com/dgreif/ring/commit/4d86e1d8bbf7839becb127ebbeed37944ca27d3a) Thanks [@dgreif](https://github.com/dgreif)! - Update dependencies

- Updated dependencies [[`4d86e1d`](https://github.com/dgreif/ring/commit/4d86e1d8bbf7839becb127ebbeed37944ca27d3a)]:
  - ring-client-api@11.7.1

## 11.7.0

### Minor Changes

- [`4fe3fed`](https://github.com/dgreif/ring/commit/4fe3fed87b6fac5f4f4661f80693be44c35f75f4) Thanks [@dgreif](https://github.com/dgreif)! - Add support of Intercoms. Currently the only supported features are unlocking and checking the battery level.

- [`9847506`](https://github.com/dgreif/ring/commit/98475068c9e568d3400a2e88d7de0fdb34b102c9) Thanks [@dgreif](https://github.com/dgreif)! - Add programmable switch for intercom doorbell press

- [`a862bd2`](https://github.com/dgreif/ring/commit/a862bd28d52c9c85709ba2f0fc2c912b7886e836) Thanks [@dgreif](https://github.com/dgreif)! - Add true doorbell service for intercoms. This can trigger Homepods to chime when the intercom doorbell is pressed

- [`836c580`](https://github.com/dgreif/ring/commit/836c580c4247324e18c92674f11840385c989c5f) Thanks [@dgreif](https://github.com/dgreif)! - Automatically subscribe for ding events on intercoms

- [`56a7894`](https://github.com/dgreif/ring/commit/56a7894c3e5515b7d8678cb3902b593078449446) Thanks [@dgreif](https://github.com/dgreif)! - Detect unlock notification from intercom

### Patch Changes

- [`503e34f`](https://github.com/dgreif/ring/commit/503e34fb92d59304b0d33d7ab12216f4c38bddba) Thanks [@dgreif](https://github.com/dgreif)! - Fixed a typo which caused all cameras to be recognized as wired cameras. This lead to slower notifications for battery cameras and removed the battery level in HomeKit. Big thanks to @satrik for pointing me in the right direction to track down these issues!

- [`321c983`](https://github.com/dgreif/ring/commit/321c9831ed4208c14f09b943543c6f05f7f170f7) Thanks [@dgreif](https://github.com/dgreif)! - Fix payload sent for unlocking doors via Ring Intercom

- Updated dependencies [[`503e34f`](https://github.com/dgreif/ring/commit/503e34fb92d59304b0d33d7ab12216f4c38bddba), [`4fe3fed`](https://github.com/dgreif/ring/commit/4fe3fed87b6fac5f4f4661f80693be44c35f75f4), [`321c983`](https://github.com/dgreif/ring/commit/321c9831ed4208c14f09b943543c6f05f7f170f7), [`c084848`](https://github.com/dgreif/ring/commit/c0848484388ade6308387e2047186325d4880f52), [`836c580`](https://github.com/dgreif/ring/commit/836c580c4247324e18c92674f11840385c989c5f), [`56a7894`](https://github.com/dgreif/ring/commit/56a7894c3e5515b7d8678cb3902b593078449446)]:
  - ring-client-api@11.7.0

## 11.6.0

### Minor Changes

- c9c40ba: Add Spotlight Cam Pro device type

### Patch Changes

- 30cf112: Include changelog in homebridge releases
- Updated dependencies [c9c40ba]
  - ring-client-api@11.6.0

## 11.5.2

### Patch Changes

- daa5c31: Configure GitHub Releases with changesets action
- Updated dependencies [daa5c31]
  - ring-client-api@11.5.2

## 11.5.1

### Patch Changes

- 4150162: Remove references to homebridge dependency, which was causing plugin to fail to load on HOOBS and some homebridge environments
  - ring-client-api@11.5.1

## 11.5.0

### Minor Changes

- 8cb9617: Add support for ONVIF cameras

### Patch Changes

- Updated dependencies [8cb9617]
- Updated dependencies [de3e1ba]
  - ring-client-api@11.5.0

## 11.4.0

### Minor Changes

- 95f09a8: Updated the ring repository to a modern monorepo setup. This should not impact consumers of the packages, but please open an issue if you see something odd after this change.

### Patch Changes

- 95f09a8: Updated dependencies
- Updated dependencies [95f09a8]
- Updated dependencies [95f09a8]
  - ring-client-api@11.4.0

### [11.3.1](https://github.com/dgreif/ring/compare/v11.3.0...v11.3.1) (2022-10-15)

### Bug Fixes

- update dependencies ([1c8f4f1](https://github.com/dgreif/ring/commit/1c8f4f1a12e9c77c8384477cd0b45e2b0a10aba4))

## [11.3.0](https://github.com/dgreif/ring/compare/v11.2.1...v11.3.0) (2022-10-02)

### Features

- allow node 18 ([b62bcb3](https://github.com/dgreif/ring/commit/b62bcb39855152dd0207d117cdec5830d04fe508)), closes [#1048](https://github.com/dgreif/ring/issues/1048)

### Bug Fixes

- **homebridge:** prevent undefined brightness for alarms ([08aa0ea](https://github.com/dgreif/ring/commit/08aa0eaf13b790e3622016e751459126ee05bfe7)), closes [#1057](https://github.com/dgreif/ring/issues/1057)
- **homebridge:** update homebridge ui deps ([742c316](https://github.com/dgreif/ring/commit/742c316e26d246580c57e251bdb06ea3a497e515))
- update dependencies ([35f1932](https://github.com/dgreif/ring/commit/35f19320ab86ca53c3046fd79b013769c2b9a12a))

### [11.2.1](https://github.com/dgreif/ring/compare/v11.2.0...v11.2.1) (2022-08-28)

### Bug Fixes

- **homebridge:** prevent double ding notifications ([9b63104](https://github.com/dgreif/ring/commit/9b631046ac69f256cf129eaa92e388cce1228636)), closes [#944](https://github.com/dgreif/ring/issues/944)
- use correct name for lpd_v4 camera ([2425a14](https://github.com/dgreif/ring/commit/2425a1496faa66f3a6080d174b2628d97bf96da1)), closes [#951](https://github.com/dgreif/ring/issues/951)

## [11.2.0](https://github.com/dgreif/ring/compare/v11.1.0...v11.2.0) (2022-08-27)

### Features

- add `lpd_v4` camera model ([efa5491](https://github.com/dgreif/ring/commit/efa5491ff46535d7c04062bc3273609e5a1184d7)), closes [#951](https://github.com/dgreif/ring/issues/951)
- **homebridge:** allow logs to be disabled with `disableLogs` ([67e02a0](https://github.com/dgreif/ring/commit/67e02a0effdf88f0bcf3e91d231737b52d3727c4)), closes [#906](https://github.com/dgreif/ring/issues/906)
- **homebridge:** support brightness for alarm base station and keypads ([bbccf1e](https://github.com/dgreif/ring/commit/bbccf1e453041fd88665930fea98a0ca117a6eb4)), closes [#872](https://github.com/dgreif/ring/issues/872)

### Bug Fixes

- **homebridge:** hide motion sensor for unequipped bulbs ([3f72cb9](https://github.com/dgreif/ring/commit/3f72cb9ffb3bc4b3a3f61ad9a0d05ca59054df0c)), closes [#1001](https://github.com/dgreif/ring/issues/1001)
- **homebridge:** maintain night mode across bridge reboots ([6610445](https://github.com/dgreif/ring/commit/6610445e4b46cc682ca4c584793157d8d182ea8d)), closes [#908](https://github.com/dgreif/ring/issues/908)

## [11.1.0](https://github.com/dgreif/ring/compare/v11.0.7...v11.1.0) (2022-08-21)

### Features

- **homebridge:** allow cameras to be unbridged ([7302298](https://github.com/dgreif/ring/commit/73022983eed59e6af4bfdf0d8f1ee9d8ee8f6953))
- **homebridge:** use opus transcoding for unbridge cameras ([e9eb7a4](https://github.com/dgreif/ring/commit/e9eb7a4940ce7d01dee920593af3bdd12e25fa1a))

### Bug Fixes

- **homebridge:** add unbridgeCameras option to ui schema ([e97047d](https://github.com/dgreif/ring/commit/e97047df7d959caee95f958a3a6aed5537f93f58))
- update dependencies ([20584cd](https://github.com/dgreif/ring/commit/20584cdb6fe3d9fa9fd598a1bec612cfe37e3e82))
- update dependencies ([6f98cdf](https://github.com/dgreif/ring/commit/6f98cdf48895daf3217890b6631a6dbb2ccd340f))

### [11.0.7](https://github.com/dgreif/ring/compare/v11.0.6...v11.0.7) (2022-07-10)

### Bug Fixes

- hide errors from snapshot request timeouts ([f997e34](https://github.com/dgreif/ring/commit/f997e340ad3c579d059ae07c11ad82ddc5ceb181)), closes [#932](https://github.com/dgreif/ring/issues/932)
- update dependencies ([ce0bf2a](https://github.com/dgreif/ring/commit/ce0bf2aa81d55e629931f38ba2c6ca16a79fa0d2))

### [11.0.6](https://github.com/dgreif/ring/compare/v11.0.5...v11.0.6) (2022-06-29)

### Bug Fixes

- update dependencies ([0c91c3e](https://github.com/dgreif/ring/commit/0c91c3e6e9c93883cde6275960be0adf930297cf))

### [11.0.5](https://github.com/dgreif/ring/compare/v11.0.4...v11.0.5) (2022-06-12)

### Bug Fixes

- update dependencies ([088271f](https://github.com/dgreif/ring/commit/088271febe1ccd77981f0586dea811206d11ca42))

### [11.0.4](https://github.com/dgreif/ring/compare/v11.0.3...v11.0.4) (2022-05-29)

### Bug Fixes

- handle unanswered calls when transcoding ([6f9d3df](https://github.com/dgreif/ring/commit/6f9d3dfa079f046a6b5cfa140fd67eb210669429))
- update werift and ring edge connection strategy ([7b786f3](https://github.com/dgreif/ring/commit/7b786f3ffd9ad8eb4a8f03f5eac9ca6c67517aae))

### [11.0.3](https://github.com/dgreif/ring/compare/v11.0.2...v11.0.3) (2022-05-28)

### Bug Fixes

- automatically activate streams and allow key frame requests ([b129f29](https://github.com/dgreif/ring/commit/b129f29d0a3774d779e9c159fe381e4e09066c0d))
- end streaming session when connection ends ([b6bf08b](https://github.com/dgreif/ring/commit/b6bf08ba01e344faf59f6b42ea0c3b5ce384e0bf))
- **homebridge:** allow ffmpeg in config schema ([#946](https://github.com/dgreif/ring/issues/946)) ([3242bbd](https://github.com/dgreif/ring/commit/3242bbd34dd6847500839396a9e10509e8216023))
- remove race condition for sending messages to ring edge connections ([a9438d3](https://github.com/dgreif/ring/commit/a9438d3dfc5e7ad8b96881b689534c84fab637f1))
- start ring edge pings as soon as session is started ([04ad614](https://github.com/dgreif/ring/commit/04ad614cb25c9aa4b11459e5fecde9ff7766a32d))
- update dependencies including ffmpeg ([f5cd553](https://github.com/dgreif/ring/commit/f5cd553506cf0ea31a309d1350eff19c48552809))
- use random client id for every ring edge connection ([3ba78e3](https://github.com/dgreif/ring/commit/3ba78e39b9da392779005d7d76828ddd2e425e6b))

### [11.0.2](https://github.com/dgreif/ring/compare/v11.0.1...v11.0.2) (2022-05-22)

### Bug Fixes

- **api:** prevent duplicate events from `onCallEnded` ([14ee6eb](https://github.com/dgreif/ring/commit/14ee6eb90bb6ae568dcfd9e8e176c3001e422f9c)), closes [#941](https://github.com/dgreif/ring/issues/941)
- handle pcmu audio streams for incoming audio ([06f6ff1](https://github.com/dgreif/ring/commit/06f6ff10ce7c8f2b05b1a12b8f244daa200fa9ab)), closes [#930](https://github.com/dgreif/ring/issues/930)
- handle pcmu return audio ([7b86182](https://github.com/dgreif/ring/commit/7b8618261a6ccb85b9f760ee1fcc228be00fe5a6)), closes [#930](https://github.com/dgreif/ring/issues/930)
- **homebride:** use shared engines config to enforce node 16 requirement ([b748cb0](https://github.com/dgreif/ring/commit/b748cb027db0c43ae109e1ea77c6bc83f86e4913))
- prevent hanging promises from streams that fail to connect ([dd7638e](https://github.com/dgreif/ring/commit/dd7638e32626499c0be501be6b19b5d874fa974f))

### [11.0.1](https://github.com/dgreif/ring/compare/v11.0.0...v11.0.1) (2022-05-17)

### Bug Fixes

- update webrtc package ([63d003c](https://github.com/dgreif/ring/commit/63d003c1517c158663d230e6daf911c7fc765c55)), closes [#930](https://github.com/dgreif/ring/issues/930)

## [11.0.0](https://github.com/dgreif/ring/compare/v10.0.0...v11.0.0) (2022-05-08)

### ⚠ BREAKING CHANGES

- Node 12/14 are no longer supported, please update to node 16. A dependency added in v10 did not support node 12/14, which is why I'm officially dropping support now.

### Bug Fixes

- officially drop node 12 & 14 support ([3d65c77](https://github.com/dgreif/ring/commit/3d65c77fab9399f29d4fb15d0e87dfe60f3db40f)), closes [#926](https://github.com/dgreif/ring/issues/926)

## [10.0.0](https://github.com/dgreif/ring/compare/v10.0.0-beta.8...v10.0.0) (2022-05-08)

### Features

- support ring edge camera streaming ([b30d99f](https://github.com/dgreif/ring/commit/b30d99f9ffaa1fabc1d09b830cf8ba0e69fe84a0))
- receive dings from push notifications ([c9f130f](https://github.com/dgreif/ring/commit/c9f130f0f1f21b6db2454d611641ef7c29c7e620))
- **homebridge:** faster snapshots from camera notifications ([7fc821b](https://github.com/dgreif/ring/commit/7fc821b71013c36314d6d428b8152e631ea4b497))
- add `cocoa_floodlight` ([c7a7e9c](https://github.com/dgreif/ring/commit/c7a7e9cabf45ec6579a7d9a1033fa01930923243)), closes [#893](https://github.com/dgreif/ring/issues/893)
- **api:** simple webrtc session ([bac7a49](https://github.com/dgreif/ring/commit/bac7a49178bb5a22914e53fda91c0fdd522b4a74))
- **api:** allow custom peer connections for streaming ([3e9e784](https://github.com/dgreif/ring/commit/3e9e78458afe2849a8c414a6b50eec8718bf77cc))
- **api:** convert ding handling to use notifications ([5b62318](https://github.com/dgreif/ring/commit/5b62318b6a71bcc224a2b29cbd6e21162fc9891e))
- **api:** update notification types ([15d3e7e](https://github.com/dgreif/ring/commit/15d3e7e40744e2c3ed48140fa94fbc0c6f9d4088))

### Bug Fixes

- **homebridge:** add `name` option to schema so that it won't be removed by config-ui ([af6755a](https://github.com/dgreif/ring/commit/af6755aa09cf4aaad0963499ad0d1afd0beeab96)), closes [#870](https://github.com/dgreif/ring/issues/870)
- include device name when setting push token ([2466a25](https://github.com/dgreif/ring/commit/2466a2519341771d8c79557b5a61c339f31eddf6)), closes [#920](https://github.com/dgreif/ring/issues/920)
- npm audit fix ([c1fe605](https://github.com/dgreif/ring/commit/c1fe6051e46dac92b00bb2fd1202746fd576b15a))
- remove doorbell press simulation options ([e1d1225](https://github.com/dgreif/ring/commit/e1d12257b2acbdafdc6995a53d9052822c8a3460))
- update dependencies ([4b25595](https://github.com/dgreif/ring/commit/4b255950bcfbf94486192d55cfc90d966cd79d24))
- **cameras:** wait to activate session until connected ([9a49389](https://github.com/dgreif/ring/commit/9a49389aa434cc5df4cfb4ba039bad0f2a30f756))
- handle push notification for unknown camera ([cc8fc2a](https://github.com/dgreif/ring/commit/cc8fc2a6377084515d3b169a85644b2a2b13235e))
- hide ECONNRESET errors from push receiver ([1196d96](https://github.com/dgreif/ring/commit/1196d96e67e26952f18dfbe75103419a7261bd1e))
- update dependencies ([4b97fb3](https://github.com/dgreif/ring/commit/4b97fb33623248147997944bab3de4ea3c2e5ee2))
- update uuid namespace to force new client sessions ([bc3e943](https://github.com/dgreif/ring/commit/bc3e9432c41dda085845f72f332dcf480c92475d))
- separate streaming setup for ring edge vs regular cameras ([6281cf9](https://github.com/dgreif/ring/commit/6281cf966de12dcea8acc6516cd9079634734dec))
- **api:** allow snapshot to be force-updated based on options ([fa0212a](https://github.com/dgreif/ring/commit/fa0212ab539cc268f8000c5b9ea39a00799cb8d7))
- drop support for node 10 ([509d556](https://github.com/dgreif/ring/commit/509d55670b3dd4efee1be968618f6bc6b142ae2b))
- **homebridge:** increase minimum homebridge version to 1.4.0 ([d5be74a](https://github.com/dgreif/ring/commit/d5be74aae45a3e353bcaba4fc42fa25c6b2fa37e))
- remove sip calling in favor of live calls ([7aeae37](https://github.com/dgreif/ring/commit/7aeae37e6e93b68747e14983cea9c0a9229faec6))
- use Buffer.from ([2b28d90](https://github.com/dgreif/ring/commit/2b28d9028fc7f2c2e11b11cf3b27cc03f097eab2))

### ⚠ BREAKING CHANGES

- The `sendDoorbellMotionNotificationsToTv` and `sendCameraMotionNotificationsToTv` options have been removed. These options were originally inteded as a workaround for the fact that tvOS would only automatically start streaming for doorbell presses and not for motion events. tvOS 15 now supports this features as an option in the UI, so we no longer need this option at the plugin level.
- **api:** All ding-related functionality will now use the `PushNotification` type, and the `ActiveDing` type has been removed
- **api:** The `cameraDingsPollingSeconds` option has been removed. Ding events will now be received via push notifications (no setup required)
- **api:** The `treatKnockAsDing` option has been removed. Knocks should now register as "dings" automatically, though I have not been able to test this functionality
- `ring-client-api` only (homebridge not impacted) - All streaming will now be done using the new Ring api via WebRTC + WebSockets. For those using `camera.streamVideo`, you should not notice any difference. Anyone directly interacting with sip sessions, you will need to migrate to the new `LiveCall` api. It's fairly similar, and should be more reliable long term. A number of other sip-specific methods have been removed from the `RingCamera` api as well.
- Node 10 is no longer officially supported. It may still work, but could break without warning in the future.
- **homebridge:** The minimum supported homebridge version for this plugin is now 1.4.0

### Bug Fixes

- prevent push receiver ECONNRESET error from logging ([644e86d](https://github.com/dgreif/ring/commit/644e86d6517e73391139b12bac4dc048c8bedf13))

## [10.0.0-beta.8](https://github.com/dgreif/ring/compare/v10.0.0-beta.7...v10.0.0-beta.8) (2022-05-07)

### Bug Fixes

- remove unnecessary dependencies ([0acf3c3](https://github.com/dgreif/ring/commit/0acf3c35ce2b62d98e3e50ba8489996400efb4e3))

## [10.0.0-beta.7](https://github.com/dgreif/ring/compare/v10.0.0-beta.6...v10.0.0-beta.7) (2022-05-07)

### ⚠ BREAKING CHANGES

- The `sendDoorbellMotionNotificationsToTv` and `sendCameraMotionNotificationsToTv` options have been removed. These options were originally inteded as a workaround for the fact that tvOS would only automatically start streaming for doorbell presses and not for motion events. tvOS 15 now supports this features as an option in the UI, so we no longer need this option at the plugin level.

### Features

- add `cocoa_floodlight` ([c7a7e9c](https://github.com/dgreif/ring/commit/c7a7e9cabf45ec6579a7d9a1033fa01930923243)), closes [#893](https://github.com/dgreif/ring/issues/893)
- **api:** simple webrtc session ([bac7a49](https://github.com/dgreif/ring/commit/bac7a49178bb5a22914e53fda91c0fdd522b4a74))

### Bug Fixes

- **homebridge:** add `name` option to schema so that it won't be removed by config-ui ([af6755a](https://github.com/dgreif/ring/commit/af6755aa09cf4aaad0963499ad0d1afd0beeab96)), closes [#870](https://github.com/dgreif/ring/issues/870)
- include device name when setting push token ([2466a25](https://github.com/dgreif/ring/commit/2466a2519341771d8c79557b5a61c339f31eddf6)), closes [#920](https://github.com/dgreif/ring/issues/920)
- npm audit fix ([c1fe605](https://github.com/dgreif/ring/commit/c1fe6051e46dac92b00bb2fd1202746fd576b15a))
- remove doorbell press simulation options ([e1d1225](https://github.com/dgreif/ring/commit/e1d12257b2acbdafdc6995a53d9052822c8a3460))

## [10.0.0-beta.6](https://github.com/dgreif/ring/compare/v10.0.0-beta.5...v10.0.0-beta.6) (2022-05-06)

### Features

- **api:** allow custom peer connections for streaming ([3e9e784](https://github.com/dgreif/ring/commit/3e9e78458afe2849a8c414a6b50eec8718bf77cc))

### Bug Fixes

- update dependencies ([4b25595](https://github.com/dgreif/ring/commit/4b255950bcfbf94486192d55cfc90d966cd79d24))

## [10.0.0-beta.5](https://github.com/dgreif/ring/compare/v10.0.0-beta.4...v10.0.0-beta.5) (2022-04-10)

### Bug Fixes

- **cameras:** wait to activate session until connected ([9a49389](https://github.com/dgreif/ring/commit/9a49389aa434cc5df4cfb4ba039bad0f2a30f756))
- handle push notification for unknown camera ([cc8fc2a](https://github.com/dgreif/ring/commit/cc8fc2a6377084515d3b169a85644b2a2b13235e))
- hide ECONNRESET errors from push receiver ([1196d96](https://github.com/dgreif/ring/commit/1196d96e67e26952f18dfbe75103419a7261bd1e))
- restore dual battery level calculations ([26fa84d](https://github.com/dgreif/ring/commit/26fa84dbd4bbcea8208fd0ade81c54c407aabf63))
- update dependencies ([4b97fb3](https://github.com/dgreif/ring/commit/4b97fb33623248147997944bab3de4ea3c2e5ee2))

## [10.0.0-beta.4](https://github.com/dgreif/ring/compare/v10.0.0-beta.3...v10.0.0-beta.4) (2022-04-03)

### ⚠ BREAKING CHANGES

- **api:** All ding-related functionality will now use the `PushNotification` type, and the `ActiveDing` type has been removed
- **api:** The `cameraDingsPollingSeconds` option has been removed. Ding events will now be received via push notifications (no setup required)
- **api:** The `treatKnockAsDing` option has been removed. Knocks should now register as "dings" automatically, though I have not been able to test this functionality

### Features

- **api:** convert ding handling to use notifications ([5b62318](https://github.com/dgreif/ring/commit/5b62318b6a71bcc224a2b29cbd6e21162fc9891e))
- **api:** update notification types ([15d3e7e](https://github.com/dgreif/ring/commit/15d3e7e40744e2c3ed48140fa94fbc0c6f9d4088))
- **homebridge:** faster snapshots from camera notifications ([7fc821b](https://github.com/dgreif/ring/commit/7fc821b71013c36314d6d428b8152e631ea4b497))
- receive dings from push notifications ([c9f130f](https://github.com/dgreif/ring/commit/c9f130f0f1f21b6db2454d611641ef7c29c7e620))

### Bug Fixes

- more closely match ring edge live streaming setup flow ([4bb3189](https://github.com/dgreif/ring/commit/4bb3189d6ce6614f7af64d04b410c3922957d555))
- update uuid namespace to force new client sessions ([bc3e943](https://github.com/dgreif/ring/commit/bc3e9432c41dda085845f72f332dcf480c92475d))
- use camera health to determine battery and charging status ([fac7033](https://github.com/dgreif/ring/commit/fac70331bdd4dd94bc6caa143eb1bcb9ead06923)), closes [#873](https://github.com/dgreif/ring/issues/873)

## [10.0.0-beta.3](https://github.com/dgreif/ring/compare/v10.0.0-beta.2...v10.0.0-beta.3) (2022-03-26)

### Bug Fixes

- separate streaming setup for ring edge vs regular cameras ([6281cf9](https://github.com/dgreif/ring/commit/6281cf966de12dcea8acc6516cd9079634734dec))

## [10.0.0-beta.2](https://github.com/dgreif/ring/compare/v10.0.0-beta.1...v10.0.0-beta.2) (2022-03-26)

### Features

- support ring edge camera streaming ([b30d99f](https://github.com/dgreif/ring/commit/b30d99f9ffaa1fabc1d09b830cf8ba0e69fe84a0))

### Bug Fixes

- **api:** allow snapshot to be force-updated based on options ([fa0212a](https://github.com/dgreif/ring/commit/fa0212ab539cc268f8000c5b9ea39a00799cb8d7))

## [10.0.0-beta.1](https://github.com/dgreif/ring/compare/v10.0.0-beta.0...v10.0.0-beta.1) (2022-02-27)

### ⚠ BREAKING CHANGES

- **homebridge:** For anyone who updated to the 10.0 beta and had their cameras reset in HomeKit, this change will cause another reset. This moves the audio codecs back to what they were before the 10.0 beta, which means anyone upgrading directly from v9 will _not_ experience a reset of the cameras. Using native Opus was an experimental feature, which ultimately lead to a degraded user experience.

### Bug Fixes

- allow video transcoding to be skipped ([1ef8cdd](https://github.com/dgreif/ring/commit/1ef8cdd54d1f118a8fdcfd28f6970d9c8b7c65f9))
- **homebridge:** switch back to aac-eld from opus ([7dcd2a0](https://github.com/dgreif/ring/commit/7dcd2a087da7c1b24cc9bdd3c3919af5e6fb7997))

## [10.0.0-beta.0](https://github.com/dgreif/ring/compare/v9.25.0-beta.1...v10.0.0-beta.0) (2022-02-18)

### ⚠ BREAKING CHANGES

- `ring-client-api` only (homebridge not impacted) - All streaming will now be done using the new Ring api via WebRTC + WebSockets. For those using `camera.streamVideo`, you should not notice any difference. Anyone directly interacting with sip sessions, you will need to migrate to the new `LiveCall` api. It's fairly similar, and should be more reliable long term. A number of other sip-specific methods have been removed from the `RingCamera` api as well.
- Node 10 is no longer officially supported. It may still work, but could break without warning in the future.
- **homebridge:** The minimum supported homebridge version for this plugin is now 1.4.0
- **homebridge:** This change will break all existing automations related to cameras, and will likely move them back to the default room in HomeKit. Once updated, you will have to set up your automations again manually. This is necessary to get camera audio working again after the switch to Opus
- **homebridge:** Switching to Opus requires the camera to be removed and re-added to HomeKit. Until this is done, you will not receive audio from your cameras.

### Features

- add floodlight pro ([f749d38](https://github.com/dgreif/ring/commit/f749d38e0528e631864bf20819692a466744e1f2)), closes [#889](https://github.com/dgreif/ring/issues/889)
- **homebridge:** stream opus audio without ffmpeg for transcoding ([ee142bc](https://github.com/dgreif/ring/commit/ee142bc0eee9dcfda41d162b2105535b8fdcbf9a))

### Bug Fixes

- drop support for node 10 ([509d556](https://github.com/dgreif/ring/commit/509d55670b3dd4efee1be968618f6bc6b142ae2b))
- **homebridge:** force cameras to be recreated in HomeKit ([94a1520](https://github.com/dgreif/ring/commit/94a15204f4a9ccbe94968be8db05add6baa5fcfa))
- **homebridge:** increase minimum homebridge version to 1.4.0 ([d5be74a](https://github.com/dgreif/ring/commit/d5be74aae45a3e353bcaba4fc42fa25c6b2fa37e))
- remove sip calling in favor of live calls ([7aeae37](https://github.com/dgreif/ring/commit/7aeae37e6e93b68747e14983cea9c0a9229faec6))
- use Buffer.from ([2b28d90](https://github.com/dgreif/ring/commit/2b28d9028fc7f2c2e11b11cf3b27cc03f097eab2))

## [9.25.0-beta.1](https://github.com/dgreif/ring/compare/v9.25.0-beta.0...v9.25.0-beta.1) (2022-02-14)

### Features

- use new WebRTC endpoint for live calls ([6e7779f](https://github.com/dgreif/ring/commit/6e7779feef9789583921fc44bab32c099f3026d2))

## [9.25.0-beta.0](https://github.com/dgreif/ring/compare/v9.24.0...v9.25.0-beta.0) (2022-01-29)

### Features

- **api:** decouple ffmpeg prep from execution ([#859](https://github.com/dgreif/ring/issues/859)) ([e3cc9d1](https://github.com/dgreif/ring/commit/e3cc9d15584377bf2be94a9d457efc3dfcb4bd8b))
- handle new camera types with no battery ([11ae286](https://github.com/dgreif/ring/commit/11ae28697d8cb0e2da71e880c82e1883f04047b9))
- slightly faster snapshots via new endpoint ([b840471](https://github.com/dgreif/ring/commit/b840471bc6b7b66e5873370251bd57c1a35b267a))

## [9.24.0](https://github.com/dgreif/ring/compare/v9.23.0...v9.24.0) (2022-01-22)

### Features

- support glassbreak sensor ([98271f9](https://github.com/dgreif/ring/commit/98271f91f13aaae051fccaab7165cd17f2a2377c))

### Bug Fixes

- allow process to exit when RingApi.disconnect() is called ([#851](https://github.com/dgreif/ring/issues/851)) ([8ef25ac](https://github.com/dgreif/ring/commit/8ef25acca66c533873b7fd43c7c899e34b4a7617))
- avoid error when ring terminates video stream ([7717d5e](https://github.com/dgreif/ring/commit/7717d5eaa40afed3d34f0e8e6eea1402e21afef7)), closes [#853](https://github.com/dgreif/ring/issues/853)
- update dependencies ([c80d052](https://github.com/dgreif/ring/commit/c80d052f9eaf4c0a50a495166177daa40299ffa7))

## [9.23.0](https://github.com/dgreif/ring/compare/v9.22.1...v9.23.0) (2021-10-17)

### Features

- **homebridge:** config option to hide camera lights ([58be17c](https://github.com/dgreif/ring/commit/58be17cfee524bfb158566e59d60438e9b6f0f5d)), closes [#802](https://github.com/dgreif/ring/issues/802)
- **homebridge:** option to treat "knock" as a ding ([7ece8b2](https://github.com/dgreif/ring/commit/7ece8b25314ef403a6c2bab6a28476a3b7229507)), closes [#514](https://github.com/dgreif/ring/issues/514)

### Bug Fixes

- update dependencies ([b685e27](https://github.com/dgreif/ring/commit/b685e27e952a94635a277848821ebfa640d50ee2))

### [9.22.1](https://github.com/dgreif/ring/compare/v9.22.0...v9.22.1) (2021-10-13)

### Bug Fixes

- **homebridge:** prevent login attempt for null refresh tokens ([#791](https://github.com/dgreif/ring/issues/791)) ([bbc9db5](https://github.com/dgreif/ring/commit/bbc9db5578f9b3ed2af49256c8581fef5af8e134))

## [9.22.0](https://github.com/dgreif/ring/compare/v9.21.2...v9.22.0) (2021-10-02)

### Features

- support unknown zwave switch ([9a0a0b9](https://github.com/dgreif/ring/commit/9a0a0b9a3518e2ab9ec732d61fc1102a4e3b9458)), closes [#775](https://github.com/dgreif/ring/issues/775)

### Bug Fixes

- handle promise rejections ([2df5591](https://github.com/dgreif/ring/commit/2df559128fbaeda7de6a64fa7029c86a08b26633))
- **homebridge:** handle camera stream ending before it is active ([4a0edc0](https://github.com/dgreif/ring/commit/4a0edc031fa6093ec0fa873f04479efa98307bc1)), closes [#762](https://github.com/dgreif/ring/issues/762)
- update dependencies ([24d5fde](https://github.com/dgreif/ring/commit/24d5fde5f456fa9bb3191c0dc8fa2b483a7ee310))

### [9.21.2](https://github.com/dgreif/ring/compare/v9.21.1...v9.21.2) (2021-09-08)

### Bug Fixes

- handle uncaught auth errors ([5442434](https://github.com/dgreif/ring/commit/544243497c6a4361f4eacecfa5e06bd6f24b29bd)), closes [#443](https://github.com/dgreif/ring/issues/443)

### [9.21.1](https://github.com/dgreif/ring/compare/v9.21.0...v9.21.1) (2021-09-04)

### Bug Fixes

- **homebridge:** avoid setting `ALARM_TRIGGERED` as alarm target state ([a011ea4](https://github.com/dgreif/ring/commit/a011ea47633a6605f46a8fc0fe4f81322e02635d)), closes [#755](https://github.com/dgreif/ring/issues/755)
- **homebridge:** prevent camera light from showing wrong status after toggling ([93c3b92](https://github.com/dgreif/ring/commit/93c3b92c9e0c5645e955bf99a50347d6e404e6b7)), closes [#751](https://github.com/dgreif/ring/issues/751)
- update dependencies ([c13501e](https://github.com/dgreif/ring/commit/c13501e3e6b630214e48185225bb8c8d655c2a06))

## [9.21.0](https://github.com/dgreif/ring/compare/v9.20.1...v9.21.0) (2021-08-14)

### Features

- add panic button to known device types ([ff26b8d](https://github.com/dgreif/ring/commit/ff26b8d79182ccacf977b0479e30da2229b81367)), closes [#610](https://github.com/dgreif/ring/issues/610)

### Bug Fixes

- handle uncaught promise rejections ([93622c0](https://github.com/dgreif/ring/commit/93622c094ee903aa8b9f008202a49aa12965998a)), closes [#443](https://github.com/dgreif/ring/issues/443)
- **homebridge:** keep alarm in night mode when armed in night mode ([f192fd9](https://github.com/dgreif/ring/commit/f192fd962bf2f5c0a2a8ff7eac6cc5bb977a3e89)), closes [#726](https://github.com/dgreif/ring/issues/726) [#545](https://github.com/dgreif/ring/issues/545)
- prevent auth token from being used after it expires ([9298758](https://github.com/dgreif/ring/commit/9298758738a9b98e2a184954e1381153aca19f83))
- update dependencies ([3e81c68](https://github.com/dgreif/ring/commit/3e81c68cd949ae9ca01af61fefa5be07a4209dac))

### [9.20.1](https://github.com/dgreif/ring/compare/v9.20.0...v9.20.1) (2021-08-12)

### Bug Fixes

- **homebridge:** mask password in homebridge-ui ([2711aaa](https://github.com/dgreif/ring/commit/2711aaa69ee8064e711e2c2405e239dd20dea5bb))
- remove http2 ([9e2abeb](https://github.com/dgreif/ring/commit/9e2abeb0a07e0ae40b4945617c3b3c8b4287c46f))

## [9.20.0](https://github.com/dgreif/ring/compare/v9.19.0...v9.20.0) (2021-08-06)

### Features

- `getHealth` for chimes, and new chime models ([d78f92b](https://github.com/dgreif/ring/commit/d78f92b0914204f246d9d380abc5eb5b2b936d42)), closes [#720](https://github.com/dgreif/ring/issues/720)

### Bug Fixes

- update dependencies ([e225e96](https://github.com/dgreif/ring/commit/e225e9620e5963e1cd554de06213bd156ec343d3)), closes [#626](https://github.com/dgreif/ring/issues/626)

## [9.19.0](https://github.com/dgreif/ring/compare/v9.18.6...v9.19.0) (2021-07-31)

### Features

- **homebridge:** custom ui for config-ui-x ([4705d58](https://github.com/dgreif/ring/commit/4705d5896b445cec8b1cf737be7a1bda889d9166)), closes [#696](https://github.com/dgreif/ring/issues/696)
- specific prompt for 2fa from authenticator app ([bed30d3](https://github.com/dgreif/ring/commit/bed30d34acc330ab0a9f69b7cfd7fd687d2f2053))

### Bug Fixes

- retry request for 504 response ([434157c](https://github.com/dgreif/ring/commit/434157c98eb9c197ef13c0dcae1bc65031e86e7d)), closes [#697](https://github.com/dgreif/ring/issues/697)

### [9.18.6](https://github.com/dgreif/ring/compare/v9.18.5...v9.18.6) (2021-07-28)

### Bug Fixes

- use new `locations` endpoint to avoid 404 ([d3b26e8](https://github.com/dgreif/ring/commit/d3b26e823978aefde2c8500244e057d9e1f8bcff)), closes [#706](https://github.com/dgreif/ring/issues/706) [#702](https://github.com/dgreif/ring/issues/702)

### [9.18.5](https://github.com/dgreif/ring/compare/v9.18.4...v9.18.5) (2021-07-26)

### Bug Fixes

- remove unnecessary log in sip ([0392904](https://github.com/dgreif/ring/commit/0392904189fafed40e479b1dc406d59aca63b265))

### [9.18.4](https://github.com/dgreif/ring/compare/v9.18.3...v9.18.4) (2021-07-26)

### Bug Fixes

- keepalive to keep stream open longer than 30 seconds ([5e79527](https://github.com/dgreif/ring/commit/5e7952771eedec0c3be7fcb8b5ebebc71625818e)), closes [#479](https://github.com/dgreif/ring/issues/479)

### [9.18.3](https://github.com/dgreif/ring/compare/v9.18.2...v9.18.3) (2021-07-24)

### Bug Fixes

- graceful recovery after api is unreachable ([5fdc0b3](https://github.com/dgreif/ring/commit/5fdc0b3247f2d682fd2226b52a5f7b4c97f0e77c)), closes [#616](https://github.com/dgreif/ring/issues/616)

### [9.18.2](https://github.com/dgreif/ring/compare/v9.18.1...v9.18.2) (2021-07-17)

### Bug Fixes

- correct type dependencies for client-api use in other ts projects ([43735f7](https://github.com/dgreif/ring/commit/43735f77a2867ee60b78bd09a8bf9868889edef5))
- update dependencies ([61b2ee6](https://github.com/dgreif/ring/commit/61b2ee67f9003fe580b272f40aadab7fca71f215))
- update dependencies ([71e3519](https://github.com/dgreif/ring/commit/71e35199ff55f35e9ffd8b38a4b2d841e786b40f))

### [9.18.1](https://github.com/dgreif/ring/compare/v9.18.0...v9.18.1) (2021-05-17)

### Bug Fixes

- update dependencies ([cbbf630](https://github.com/dgreif/ring/commit/cbbf630db42ddd75ca413aab63af4466ca30c528))
- update dependencies ([6f05b94](https://github.com/dgreif/ring/commit/6f05b9467478350c31ad634977297a7202dfeef8))

## [9.18.0](https://github.com/dgreif/ring/compare/v9.17.0...v9.18.0) (2021-05-02)

### Features

- update dependencies ([8e4e148](https://github.com/dgreif/ring/commit/8e4e14839653147989dce5f649f591da7267a5ca))
- **api:** add support for updating device settings for cameras ([#625](https://github.com/dgreif/ring/issues/625)) ([77ecb45](https://github.com/dgreif/ring/commit/77ecb45f82582ce8c50edf38f234f284b8c13fcd))

### Bug Fixes

- more reliable streaming with new media servers ([6503813](https://github.com/dgreif/ring/commit/65038139074e7199236b6049b6ed62e0f0b8f932))

## [9.17.0](https://github.com/dgreif/ring/compare/v9.16.0...v9.17.0) (2021-04-17)

### Features

- **api:** add support for enabling location modes ([#612](https://github.com/dgreif/ring/issues/612)) ([055e5f0](https://github.com/dgreif/ring/commit/055e5f0b350e0dc53fe8d5253da54683e3a9c25e))

## [9.16.0](https://github.com/dgreif/ring/compare/v9.15.6...v9.16.0) (2021-04-09)

### Features

- support outdoor smart plug ([79b28fb](https://github.com/dgreif/ring/commit/79b28fb81645b9c8c634c090797ae3d2d21e1dd5))

### Bug Fixes

- update dependencies ([9210476](https://github.com/dgreif/ring/commit/9210476cd82b3bcf81cf7e6679f51d658e9239ed))

### [9.15.6](https://github.com/dgreif/ring/compare/v9.15.5...v9.15.6) (2021-04-02)

### Bug Fixes

- more reliable port reservation for streams ([16d6866](https://github.com/dgreif/ring/commit/16d6866685c3eb9dfc9715d082678a5fcb5ce722))
- update dependencies ([e8534da](https://github.com/dgreif/ring/commit/e8534da8ba53d8514ce39e280dbc34308246f9d6))

### [9.15.5](https://github.com/dgreif/ring/compare/v9.15.4...v9.15.5) (2021-03-19)

### Bug Fixes

- **homebridge:** prevent empty image buffer warnings ([1f64c4e](https://github.com/dgreif/ring/commit/1f64c4e610b8a659d609380629650b606064f72e)), closes [#594](https://github.com/dgreif/ring/issues/594) [#592](https://github.com/dgreif/ring/issues/592)
- update dependencies ([e9d4fe0](https://github.com/dgreif/ring/commit/e9d4fe0c3bd6bb0d78d0b2781357825429af03d1))

### [9.15.4](https://github.com/dgreif/ring/compare/v9.15.3...v9.15.4) (2021-03-04)

### Bug Fixes

- **homebridge:** less snapshot logging ([264fe5d](https://github.com/dgreif/ring/commit/264fe5d0552d117b294efd95adac5bc25789e55c)), closes [#587](https://github.com/dgreif/ring/issues/587)
- update dependencies ([b27d1a1](https://github.com/dgreif/ring/commit/b27d1a16af5f411839ad6885d37e254c5ba6687e))

### [9.15.3](https://github.com/dgreif/ring/compare/v9.15.2...v9.15.3) (2021-02-21)

### Bug Fixes

- **homebridge:** avoid logging intentionally hidden accessories ([75eb3bc](https://github.com/dgreif/ring/commit/75eb3bc6ac456e02e5ff79dced4e78034b7e9261))
- **homebridge:** store system id on disk to avoid random session id ([8662b0c](https://github.com/dgreif/ring/commit/8662b0c5b8c77f8df166a982be7d96c2eb8d4e54)), closes [#521](https://github.com/dgreif/ring/issues/521)
- ignore `notYetParticipatingInMode` when determining location modes support ([de61bc5](https://github.com/dgreif/ring/commit/de61bc518d84c3c536910157a3502158fbd88493)), closes [#565](https://github.com/dgreif/ring/issues/565)

### [9.15.2](https://github.com/dgreif/ring/compare/v9.15.1...v9.15.2) (2021-02-20)

### Bug Fixes

- update dependencies ([1964c8f](https://github.com/dgreif/ring/commit/1964c8f7a910ce3055aa9c244b813c74926896e1))
- **api:** allow camera.getEvents() with no options ([03fd4e5](https://github.com/dgreif/ring/commit/03fd4e5c61f3ff715059152a8ce6fb4dc5873eac))
- **homebridge:** cache snapshot longer for battery cams with `avoidSnapshotBatteryDrain` ([e5a65e8](https://github.com/dgreif/ring/commit/e5a65e80ff89e9b7eb7ae16397a4c8c32bd9ec78)), closes [#502](https://github.com/dgreif/ring/issues/502)

### [9.15.1](https://github.com/dgreif/ring/compare/v9.15.0...v9.15.1) (2021-02-15)

### Bug Fixes

- **homebridge:** use `Service.BatteryService` instead of `Service.Battery` ([2228a05](https://github.com/dgreif/ring/commit/2228a058ff523b316aa1b1f1affadf6871a9f83f))

## [9.15.0](https://github.com/dgreif/ring/compare/v9.14.2...v9.15.0) (2021-02-15)

### Features

- remove snapshot restrictions for battery cams in wired mode ([bc8e2cc](https://github.com/dgreif/ring/commit/bc8e2cc95f76ffe92076f9edde757f6c24bf6bad)), closes [#502](https://github.com/dgreif/ring/issues/502)
- **homebridge:** show charging status for battery cams ([#571](https://github.com/dgreif/ring/issues/571)) ([06fdf1c](https://github.com/dgreif/ring/commit/06fdf1cb9643cd83a20cec99c3a6a45b8abf9669))

### Bug Fixes

- update dependencies ([885da2e](https://github.com/dgreif/ring/commit/885da2e24055338c0f6be72d80aa64b1a11b472b))

### [9.14.2](https://github.com/dgreif/ring/compare/v9.14.1...v9.14.2) (2021-01-29)

### Bug Fixes

- **homebridge:** allow `0` for `locationModePollingSeconds` in config-ui ([3e63b7a](https://github.com/dgreif/ring/commit/3e63b7a2d3f797c18eadab406f163f971346f7c1)), closes [#561](https://github.com/dgreif/ring/issues/561)
- log wiki link for NGHTTP2_ENHANCE_YOUR_CALM error ([d26052a](https://github.com/dgreif/ring/commit/d26052a57655251f191bb287c47f74fef02c3a38)), closes [#560](https://github.com/dgreif/ring/issues/560)
- require specific versions of node lts to avoid http2 errors ([18ca92d](https://github.com/dgreif/ring/commit/18ca92d75a6a6e61f95de4e7958a52262a2ceb1e))
- update dependencies ([5e717be](https://github.com/dgreif/ring/commit/5e717bed6a0a4f7c03b131830c60c0d88d4a12b9))

### [9.14.1](https://github.com/dgreif/ring/compare/v9.14.0...v9.14.1) (2021-01-11)

### Bug Fixes

- log an error when opening websocket on node 15 ([abe2036](https://github.com/dgreif/ring/commit/abe2036c8a85eabc22b9211faf8b1acb20c4a00a)), closes [#539](https://github.com/dgreif/ring/issues/539)
- **homebridge:** log all location ids before fetching devices ([b6e0eef](https://github.com/dgreif/ring/commit/b6e0eefd8d66e88cbe0438df8d3a23eef024d563)), closes [#541](https://github.com/dgreif/ring/issues/541)
- remove keepalive and dns caching in favor of http2 ([fcfd2a6](https://github.com/dgreif/ring/commit/fcfd2a6115261543ff4a39b71391065839424223)), closes [#497](https://github.com/dgreif/ring/issues/497)
- update dependencies ([83f0090](https://github.com/dgreif/ring/commit/83f009000df03483af5e4d3030f77e64df0605a1))

## [9.14.0](https://github.com/dgreif/ring/compare/v9.13.0...v9.14.0) (2021-01-04)

### Features

- Flush DNS cache after EHOSTUNREACH ([#543](https://github.com/dgreif/ring/issues/543)) ([b71bf33](https://github.com/dgreif/ring/commit/b71bf33300ebe94be5d5bf1ff0cb3fdf65d4e9b2))

### Bug Fixes

- lock node versions to 10, 12, and 14 ([d000d62](https://github.com/dgreif/ring/commit/d000d620104b3f73804409de5dc58ed142705576))

## [9.13.0](https://github.com/dgreif/ring/compare/v9.12.8...v9.13.0) (2021-01-01)

### Features

- **api:** add `camera.setSettings()` ([0abe39b](https://github.com/dgreif/ring/commit/0abe39b9515692c9197e62f7c69f68a07786bdd1)), closes [#525](https://github.com/dgreif/ring/issues/525)

### Bug Fixes

- reset dns cache after `ENETUNREACH` ([c28b368](https://github.com/dgreif/ring/commit/c28b368c1f81e37692f477e0c449eee9f73b4222)), closes [#523](https://github.com/dgreif/ring/issues/523)
- update dependencies ([e2899f1](https://github.com/dgreif/ring/commit/e2899f12318682b4bdddc572b4b0d37211aa8971))
- **homebridge:** increase simultaneous stream limit ([6d985c4](https://github.com/dgreif/ring/commit/6d985c4d052384d13ec8d670dfe4d940f966eaa7)), closes [#518](https://github.com/dgreif/ring/issues/518)

### [9.12.8](https://github.com/dgreif/ring/compare/v9.12.7...v9.12.8) (2020-12-05)

### Bug Fixes

- use `systeminformation` to get unique hardware id ([25d48c3](https://github.com/dgreif/ring/commit/25d48c382737060a14c5b70aae40a348d8d36d58))

### [9.12.7](https://github.com/dgreif/ring/compare/v9.12.6...v9.12.7) (2020-12-03)

### Bug Fixes

- prevent camera websocket sessions from blocking api ([53d7d61](https://github.com/dgreif/ring/commit/53d7d613e25c0cc114fa75a3295cea1e880f7903))

### [9.12.6](https://github.com/dgreif/ring/compare/v9.12.5...v9.12.6) (2020-11-22)

### Bug Fixes

- dependency bump ([fc7e9e7](https://github.com/dgreif/ring/commit/fc7e9e7f813557088b2bef0d4d3e4036b2f295cb))

### [9.12.5](https://github.com/dgreif/ring/compare/v9.12.4...v9.12.5) (2020-11-20)

### Bug Fixes

- stop using http2 as workaround for recent errors ([9c5f4eb](https://github.com/dgreif/ring/commit/9c5f4eb16ec7b919e156d159a7caeff5a0b41ecc))

### [9.12.4](https://github.com/dgreif/ring/compare/v9.12.3...v9.12.4) (2020-11-13)

### Bug Fixes

- revert socket.io client version ([abd6e4a](https://github.com/dgreif/ring/commit/abd6e4a6eac23ca6a88bf1aa9d4ef3e551475b9d))

### [9.12.3](https://github.com/dgreif/ring/compare/v9.12.2...v9.12.3) (2020-11-13)

### [9.12.2](https://github.com/dgreif/ring/compare/v9.12.1...v9.12.2) (2020-10-31)

### Bug Fixes

- **homebridge:** live stream for more than 30 seconds on most cameras ([66b3eb7](https://github.com/dgreif/ring/commit/66b3eb7ace24f2b22c506bea7de24b86d6d287cd)), closes [#479](https://github.com/dgreif/ring/issues/479)

### [9.12.1](https://github.com/dgreif/ring/compare/v9.12.0...v9.12.1) (2020-10-23)

### Bug Fixes

- **homebridge:** correct audio params if audio isn't supported ([c7d4a14](https://github.com/dgreif/ring/commit/c7d4a145afad8b5fa7773785c19297aa08cf2879)), closes [#478](https://github.com/dgreif/ring/issues/478)
- **homebridge:** use custom `ffmpegPath` when checking `libfdk_aac` support ([68af136](https://github.com/dgreif/ring/commit/68af1369c55ab5a6413b2c8f8ca236bfe2bdf86a))

## [9.12.0](https://github.com/dgreif/ring/compare/v9.11.0...v9.12.0) (2020-10-17)

### Features

- support new media servers with rtp latching ([9825974](https://github.com/dgreif/ring/commit/9825974eeb628a9b0e516c78443694b004c68c34)), closes [#447](https://github.com/dgreif/ring/issues/447)

## [9.11.0](https://github.com/dgreif/ring/compare/v9.10.0...v9.11.0) (2020-10-12)

### Features

- **homebridge:** `sendDoorbellMotionNotificationsToTv` option for tvOS 14 ([7e1c315](https://github.com/dgreif/ring/commit/7e1c31511cd8d22fae63a33bc87cec89494ec6a9)), closes [#469](https://github.com/dgreif/ring/issues/469)
- `avoidSnapshotBatteryDrain` option ([7d1b530](https://github.com/dgreif/ring/commit/7d1b530acf21be583f91dc83eab3c1ba021d2831)), closes [#427](https://github.com/dgreif/ring/issues/427)

## [9.10.0](https://github.com/dgreif/ring/compare/v9.9.0...v9.10.0) (2020-10-01)

### Features

- **homebridge:** option to expose regular cameras as doorbell to show tvOS 14 notifications ([114d868](https://github.com/dgreif/ring/commit/114d8689731841a448fedd7f63862d280c783ce0))
- **homebridge:** support tilt sensor ([f9ac587](https://github.com/dgreif/ring/commit/f9ac58755faa32e60c6b735439c27e78f8c7e672))

### Bug Fixes

- hard dns cache reset on failure ([75dba2f](https://github.com/dgreif/ring/commit/75dba2faf5b5567b658bbfd069a873fd4beeb334)), closes [#449](https://github.com/dgreif/ring/issues/449)

## [9.9.0](https://github.com/dgreif/ring/compare/v9.8.2...v9.9.0) (2020-08-28)

### Features

- **homebridge:** support generic zwave sensors ([9e3356d](https://github.com/dgreif/ring/commit/9e3356d417662c87885d67e87c6484d863fbb922)), closes [#442](https://github.com/dgreif/ring/issues/442)

### Bug Fixes

- updated camera models ([c5031a2](https://github.com/dgreif/ring/commit/c5031a21347080ca5ddc50fddc64b6821de65fd9))

### [9.8.2](https://github.com/dgreif/ring/compare/v9.8.1...v9.8.2) (2020-08-20)

### Bug Fixes

- explicitly enable camera speaker for return audio ([1f0a3ed](https://github.com/dgreif/ring/commit/1f0a3edb0a59685f3c16d4bf9bc6a9093432e959)), closes [#431](https://github.com/dgreif/ring/issues/431)
- request SAVPF to force ice candidates ([f31f6fa](https://github.com/dgreif/ring/commit/f31f6fac1d189c6acfa232c6496a5465086c6259)), closes [#438](https://github.com/dgreif/ring/issues/438)

### [9.8.1](https://github.com/dgreif/ring/compare/v9.8.0...v9.8.1) (2020-08-18)

### Bug Fixes

- **homebridge:** allow video-only streams without ffmpeg ([2e39797](https://github.com/dgreif/ring/commit/2e39797742cdff6f01256537c21e58d685c72b8b))

## [9.8.0](https://github.com/dgreif/ring/compare/v9.7.3...v9.8.0) (2020-08-16)

### Features

- faster and more reliable stream connections using stun ([8299ec9](https://github.com/dgreif/ring/commit/8299ec966856215144f36f6242c1ea4b8c6a9788))

### [9.7.3](https://github.com/dgreif/ring/compare/v9.7.2...v9.7.3) (2020-08-09)

### Bug Fixes

- clearer error message when snapshot fails for battery cams ([ac63e05](https://github.com/dgreif/ring/commit/ac63e05a078f10a70d1dc7ca0bcf5f65e119e577))
- **homebridge:** respect request for ipv6 address in live stream ([a826256](https://github.com/dgreif/ring/commit/a8262566d60204f7a73cf70c3bd5a051c1f17316))

### [9.7.2](https://github.com/dgreif/ring/compare/v9.7.1...v9.7.2) (2020-08-08)

### Bug Fixes

- use default interface for local ip address ([bab2d66](https://github.com/dgreif/ring/commit/bab2d66917db1b74097d37a33d426a38ef97d8be)), closes [#424](https://github.com/dgreif/ring/issues/424)

### [9.7.1](https://github.com/dgreif/ring/compare/v9.7.0...v9.7.1) (2020-08-07)

## [9.7.0](https://github.com/dgreif/ring/compare/v9.6.0...v9.7.0) (2020-08-03)

### Features

- additional ring data types ([590e1cd](https://github.com/dgreif/ring/commit/590e1cd3e37e369d96b50c0b91fbbd5b1c51e052))

### Bug Fixes

- better logging when live streams are blocked by modes settings ([ae809f5](https://github.com/dgreif/ring/commit/ae809f54180ae61c9453b11b7b4ac8efc34f7c46)), closes [#414](https://github.com/dgreif/ring/issues/414)
- determine host ip without `ip` module ([15d2ace](https://github.com/dgreif/ring/commit/15d2ace49584d3bae9bb1f6318b60b410f91d9b1))

## [9.6.0](https://github.com/dgreif/ring/compare/v9.5.0...v9.6.0) (2020-07-12)

### Features

- add amazon key locks to device discovery tool ([4bbbb02](https://github.com/dgreif/ring/commit/4bbbb025631f453ba134ff5fa1a457a559d56b40)), closes [#384](https://github.com/dgreif/ring/issues/384)
- **api:** `api.disconnect()` to unsubscribe current instance ([add754f](https://github.com/dgreif/ring/commit/add754f8abe426d755642d8252b2cde5cd9f4f3c)), closes [#378](https://github.com/dgreif/ring/issues/378)

## [9.5.0](https://github.com/dgreif/ring/compare/v9.4.1...v9.5.0) (2020-07-11)

### Features

- **homebridge:** add `onlyDeviceTypes` option ([f9c1c1b](https://github.com/dgreif/ring/commit/f9c1c1b84a62be6fd9919f23a5891babce0e5924)), closes [#394](https://github.com/dgreif/ring/issues/394)

### Bug Fixes

- handle EREFUSED dns errors ([8c33921](https://github.com/dgreif/ring/commit/8c33921f46e326479ba0493bc3d7297dfda80373)), closes [#397](https://github.com/dgreif/ring/issues/397)
- log error from auth request ([f7caabd](https://github.com/dgreif/ring/commit/f7caabda9648a7b5fb5fc7595f5d56eaf0921fa0))

### [9.4.1](https://github.com/dgreif/ring/compare/v9.4.0...v9.4.1) (2020-07-06)

### Bug Fixes

- catch errors from dns query logging ([cfd68da](https://github.com/dgreif/ring/commit/cfd68dac4a961fbc2c437a7d128a9f779d385c88)), closes [#374](https://github.com/dgreif/ring/issues/374) [#393](https://github.com/dgreif/ring/issues/393)

## [9.4.0](https://github.com/dgreif/ring/compare/v9.3.6...v9.4.0) (2020-07-04)

### Features

- remove life time restrictions on snapshots ([0c7f226](https://github.com/dgreif/ring/commit/0c7f2263e3cdd6afe139082dd343c1cadd176524))
- **api:** `api.getProfile` to fetch user profile ([6af8874](https://github.com/dgreif/ring/commit/6af88747c24234b20900f8c5c1c91eabe5cb5aaa)), closes [#389](https://github.com/dgreif/ring/issues/389)

### Bug Fixes

- prevent new session from being created on each restart ([8c21ca0](https://github.com/dgreif/ring/commit/8c21ca06d7868ea712ccf36487c2bdd404aac0b6)), closes [#389](https://github.com/dgreif/ring/issues/389)
- **api:** prevent ding-loop when streaming from onNewDing ([#390](https://github.com/dgreif/ring/issues/390)) ([0980b33](https://github.com/dgreif/ring/commit/0980b33a5af1a6cc82a8503a14843bb53b9aac84))

### [9.3.6](https://github.com/dgreif/ring/compare/v9.3.5...v9.3.6) (2020-07-01)

### Bug Fixes

- **homebridge:** clear dns cache after ENOTFOUND ([14edaa3](https://github.com/dgreif/ring/commit/14edaa30b47a029661c4bb40b0ca3b197f2b6206)), closes [#374](https://github.com/dgreif/ring/issues/374)

### [9.3.5](https://github.com/dgreif/ring/compare/v9.3.4...v9.3.5) (2020-06-29)

### Bug Fixes

- **homebridge:** allow snapshots to be fetched after a failure ([84e97d2](https://github.com/dgreif/ring/commit/84e97d2c9d2bb436bae7f4f0f594a35178b4c5ed)), closes [#383](https://github.com/dgreif/ring/issues/383)

### [9.3.4](https://github.com/dgreif/ring/compare/v9.3.3...v9.3.4) (2020-06-28)

### Bug Fixes

- **homebridge:** remove 'fetching snapshot' placeholder image ([ff39dce](https://github.com/dgreif/ring/commit/ff39dceec1fe93a3c1806cb9dc91910d002c7b6b))
- **homebridge:** split rtcp for incoming and return audio ([55fbaec](https://github.com/dgreif/ring/commit/55fbaecac34eeb5dd3a986a2a2ced5a279acfab5))
- log an error if locationIds config is empty ([8dfc49a](https://github.com/dgreif/ring/commit/8dfc49a2905206052c5acec6ad8e7696c1c9ee35))
- throw error if user has no locations ([c988a66](https://github.com/dgreif/ring/commit/c988a66c84708a226ec41002fdfc75090417f40f)), closes [#375](https://github.com/dgreif/ring/issues/375)

### [9.3.3](https://github.com/dgreif/ring/compare/v9.3.2...v9.3.3) (2020-06-21)

### Bug Fixes

- add user agent to requests ([19ab0e6](https://github.com/dgreif/ring/commit/19ab0e6f8174d48a49ae5468b66918c7a1a138b8)), closes [#373](https://github.com/dgreif/ring/issues/373)
- **homebridge:** remove -re flag for return audio ([db951a7](https://github.com/dgreif/ring/commit/db951a7cbf319b76ad8c8d626f5bb1a2e5f42a2c))

### [9.3.2](https://github.com/dgreif/ring/compare/v9.3.1...v9.3.2) (2020-06-17)

### Bug Fixes

- remove dns caching for oauth requests ([3cd95e0](https://github.com/dgreif/ring/commit/3cd95e01d930bcac4346c7a5a3f9432160b8b316))

### [9.3.1](https://github.com/dgreif/ring/compare/v9.3.0...v9.3.1) (2020-06-17)

### Bug Fixes

- remove keepalive for oauth requests ([e37b823](https://github.com/dgreif/ring/commit/e37b82332ddcd20099a58353c94312617814f9e5))

## [9.3.0](https://github.com/dgreif/ring/compare/v9.2.0...v9.3.0) (2020-06-17)

### Features

- **homebridge:** allow devices to be hidden by id ([f28c0ca](https://github.com/dgreif/ring/commit/f28c0ca4ff70b2e628cc06ed337f9dc69563948a))

## [9.2.0](https://github.com/dgreif/ring/compare/v9.1.1...v9.2.0) (2020-06-17)

### Features

- **api:** ring chime support ([#309](https://github.com/dgreif/ring/issues/309)) ([8870d35](https://github.com/dgreif/ring/commit/8870d359b6b533a2407b9ab3170d0fdf5767d4c2))
- **api:** video search and periodic footage ([f71584e](https://github.com/dgreif/ring/commit/f71584ee574ed953fad98c234c6ed7270c77e45f))
- **homebridge:** chime with snooze, play sounds, and volume ([3581178](https://github.com/dgreif/ring/commit/3581178deb11df8791486f7f8705f0921f8d5624))

### Bug Fixes

- try for snapshots for 35 seconds ([a274d48](https://github.com/dgreif/ring/commit/a274d481c65564365efa0fadfa043ef4f1d0f9ae))
- **homebridge:** center text for fetching snapshot placeholder ([28c2f33](https://github.com/dgreif/ring/commit/28c2f3304fe27baa0db9c51a2b4eb7140b9ef188))
- improved detection of battery vs wired camera ([405423f](https://github.com/dgreif/ring/commit/405423fac53f1411a62ef95bf819080df7e34b5d))

### [9.1.1](https://github.com/dgreif/ring/compare/v9.1.0...v9.1.1) (2020-06-07)

### Bug Fixes

- **homebridge:** cache snapshots for 2 minutes ([d671ea8](https://github.com/dgreif/ring/commit/d671ea881cd953bba5b6b819ce589f9b20ddb802)), closes [#350](https://github.com/dgreif/ring/issues/350)

## [9.1.0](https://github.com/dgreif/ring/compare/v9.0.1...v9.1.0) (2020-06-06)

### Features

- add doorbell 3 ([6017a6c](https://github.com/dgreif/ring/commit/6017a6cdd65deeadb9e46833cd5e17c65dd74166)), closes [#346](https://github.com/dgreif/ring/issues/346)
- **homebridge:** placeholder image if snapshots are unavailable ([425454d](https://github.com/dgreif/ring/commit/425454debcd13c25b83836dc39d22366fad0a3f1)), closes [#318](https://github.com/dgreif/ring/issues/318)

### Bug Fixes

- log full http error in debug mode ([f1a3884](https://github.com/dgreif/ring/commit/f1a388442189ad048addc4975b4148580e101ddc))

### [9.0.1](https://github.com/dgreif/ring/compare/v9.0.0...v9.0.1) (2020-06-05)

### Bug Fixes

- log error message when request fails without response ([d22de47](https://github.com/dgreif/ring/commit/d22de47b847d40e2d17ad29bb79b25c4ff996172))

## [9.0.0](https://github.com/dgreif/ring/compare/v8.2.0...v9.0.0) (2020-06-04)

### ⚠ BREAKING CHANGES

- **homebridge:** Night Mode can now be configured as a way to bypass contact sensors for either Home or Away mode. Night Mode previously activated Home mode only. By default, Night Mode will be hidden in HomeKit.
- Night mode is no longer an option for Ring Alarm and Location Modes. Any automations that made use of Night mode will need to use Home mode instead.
- UPnP and NAT-PMP hole punching has been removed in favor of RTP latching. This should lead to a successful live stream, regardless of network configuration, network settings, and NAT type
- ffmpeg is now required for live streams. See https://github.com/dgreif/ring/wiki/FFmpeg for details

### Features

- **homebridge:** configure night mode to bypass contact sensors ([24183c4](https://github.com/dgreif/ring/commit/24183c4debc36eccf5994025d8974a012eb8ca98)), closes [#215](https://github.com/dgreif/ring/issues/215)
- add support for z-wave thermostats via ring alarm ([#331](https://github.com/dgreif/ring/issues/331)) ([3daa1f1](https://github.com/dgreif/ring/commit/3daa1f1bf2222d8e4569c02ad2bae36922df08bc))
- more reliable live streams regardless of nat type ([09a78c9](https://github.com/dgreif/ring/commit/09a78c97d51aa9a49361c5d72a4f818698b79f6f))
- use random srtp key/value for all live streams ([082567a](https://github.com/dgreif/ring/commit/082567a1ab47c987b48b43b53832ac86033f76ac))

### Bug Fixes

- **homebridge:** detect and stop inactive live streams ([3a5a007](https://github.com/dgreif/ring/commit/3a5a007b4504105559b4232bce494cc90bb5dbbd))
- **homebridge:** set light as primary service for beams ([b33233d](https://github.com/dgreif/ring/commit/b33233d460f7a1c421bb84b245924741065e0cc1))
- **homebridge:** set security system as primary service for alarm ([a888bd1](https://github.com/dgreif/ring/commit/a888bd1c37bb596570a56b305f0f5747599cd75e))
- remove night mode from alarm and location modes ([63ff8a0](https://github.com/dgreif/ring/commit/63ff8a046e6d31af203bc9b11ecb15cb0b331870))

## [8.2.0](https://github.com/dgreif/ring/compare/v8.1.0...v8.2.0) (2020-05-17)

### Features

- **homebridge:** 2-way audio ([0bdb154](https://github.com/dgreif/ring/commit/0bdb15410b72deba3e89e562ce7164d839574adb)), closes [#237](https://github.com/dgreif/ring/issues/237)

## [8.1.0](https://github.com/dgreif/ring/compare/v8.0.1...v8.1.0) (2020-05-11)

### Features

- **homebridge:** water sensor accessory ([569fed7](https://github.com/dgreif/ring/commit/569fed76a2b5448a956e018eeec93658b600f34a)), closes [#316](https://github.com/dgreif/ring/issues/316)

### Bug Fixes

- **homebridge:** cache snapshots to avoid blocking homebridge accessories ([eb75a46](https://github.com/dgreif/ring/commit/eb75a469509a5209e767c00edb4ac601a59908e4)), closes [#311](https://github.com/dgreif/ring/issues/311) [#293](https://github.com/dgreif/ring/issues/293)

### [8.0.1](https://github.com/dgreif/ring/compare/v8.0.0...v8.0.1) (2020-05-09)

### Bug Fixes

- skip external camera cleanup if `cleanupAccessoryData` is not available ([e80f832](https://github.com/dgreif/ring/commit/e80f8323d4457d05b084fbed65118783dd8e44da)), closes [#315](https://github.com/dgreif/ring/issues/315)

## [8.0.0](https://github.com/dgreif/ring/compare/v8.0.0-alpha.0...v8.0.0) (2020-05-03)

### Features

- **homebridge:** clean up persist files from old external cameras ([054691c](https://github.com/dgreif/ring/commit/054691c676539725d0e19d1bafa25d13e3fdf293))
- **homebridge:** explicit error if using cameras without homebridge 1+ ([21702da](https://github.com/dgreif/ring/commit/21702daa2a34e6381648927d615030861fa387de))
- **homebridge:** bridged cameras and homebridge 1+ ([01ac0ec](https://github.com/dgreif/ring/commit/01ac0ec4d787ef70311e58d43aca0cb84f0fe134))

### Bug Fixes

- **homebridge:** hide double and long press for doorbell programmable switch ([e8be8fb](https://github.com/dgreif/ring/commit/e8be8fb33c4413bb38d66948558e45d20ad09f46)), closes [#288](https://github.com/dgreif/ring/issues/288)

### ⚠ BREAKING CHANGES

- **homebridge:** homebridge >=1.0.0 is now required
- **homebridge:** Cameras are now bridged instead of being created as external accessories in homebridge. Once you update, you will see two copies of each of your cameras. You will need to manually remove the old cameras from HomeKit by going into the cameras settings and choosing "Remove Camera from Home". The new bridged cameras will not have this option, and will instead have a "Bridge" button. You will also need to copy over any automations that you had tied to your cameras, such as motion detection, button presses, and lighting/siren activations. Please note, this change should significantly reduce complexity while setting up homebridge-ring cameras, but will _not_ change live streaming in any way. If you had issues with live streams before, you will continue to have issues with live streams after this update.

### [7.2.2](https://github.com/dgreif/ring/compare/v7.2.1...v7.2.2) (2020-04-05)

### [7.2.1](https://github.com/dgreif/ring/compare/v7.2.0...v7.2.1) (2020-03-07)

### Bug Fixes

- **homebridge:** allow `0` for polling options to disable polling ([c89c977](https://github.com/dgreif/ring/commit/c89c977b89e0b8ead39bf0010879473d8b166ab0)), closes [#260](https://github.com/dgreif/ring/issues/260) [#266](https://github.com/dgreif/ring/issues/266)

## [7.2.0](https://github.com/dgreif/ring/compare/v7.2.0-alpha.0...v7.2.0) (2020-02-26)

### Features

- **homebridge:** use pre-built ffmpeg binary ([3911d52](https://github.com/dgreif/ring/commit/3911d528ec1379d4415134e7b450ef843cbde77d)), closes [#259](https://github.com/dgreif/ring/issues/259)

### Bug Fixes

- **homebridge:** hide location modes in more scenarios ([72d8db4](https://github.com/dgreif/ring/commit/72d8db4df1d10814cea7aad01a4678c627dcdff5)), closes [#260](https://github.com/dgreif/ring/issues/260)

## [7.1.0](https://github.com/dgreif/ring/compare/v7.0.0...v7.1.0) (2020-02-22)

### Features

- **homebridge:** location mode switch ([defe995](https://github.com/dgreif/ring/commit/defe995a3912d06a4a208ad3e2e8374a90e0d6fb)), closes [#200](https://github.com/dgreif/ring/issues/200)

## [7.0.0](https://github.com/dgreif/ring/compare/v6.2.0-alpha.0...v7.0.0) (2020-02-21)

### ⚠ BREAKING CHANGES

- email/password auth via the api is no longer supported. Ring now requires 2fa or verification codes for all account logins, so `refreshToken`s are now the only way for the api to authenticate

### Features

- **homebridge:** retrofit alarm zones as contact sensors ([a32b6e6](https://github.com/dgreif/ring/commit/a32b6e61bb634fdcccf17ced930b2b074a04668b)), closes [#192](https://github.com/dgreif/ring/issues/192) [#248](https://github.com/dgreif/ring/issues/248)
- **homebridge:** temperature sensors ([96502cc](https://github.com/dgreif/ring/commit/96502cc6bf2d24691cf1610f8f4f23653add26bd)), closes [#227](https://github.com/dgreif/ring/issues/227)
- custom device name for Control Center in Ring app ([46ea3cf](https://github.com/dgreif/ring/commit/46ea3cf1f8820995db80628e9a64c318dd33eaf7)), closes [#257](https://github.com/dgreif/ring/issues/257)

### Bug Fixes

- log 2fa code rate limiting ([64a5b70](https://github.com/dgreif/ring/commit/64a5b70120c895c59a8db6934009d987d8bb61d6))
- log wiki link for ffmpeg errors ([c453462](https://github.com/dgreif/ring/commit/c453462bc618c27635b5b1a2bebc4e03a27d09ea))
- remove email/password auth from api and homebridge config options ([2957416](https://github.com/dgreif/ring/commit/295741634b0a9ebe1ecabb788c3a7ba8d14bb6df))

## [6.2.0-alpha.0](https://github.com/dgreif/ring/compare/v6.1.1...v6.2.0-alpha.0) (2020-02-04)

### Features

- **homebridge:** retrofit alarm zones as contact sensors ([a32b6e6](https://github.com/dgreif/ring/commit/a32b6e61bb634fdcccf17ced930b2b074a04668b)), closes [#192](https://github.com/dgreif/ring/issues/192) [#248](https://github.com/dgreif/ring/issues/248)
- **homebridge:** temperature sensors ([96502cc](https://github.com/dgreif/ring/commit/96502cc6bf2d24691cf1610f8f4f23653add26bd)), closes [#227](https://github.com/dgreif/ring/issues/227)

### Bug Fixes

- log 2fa code rate limiting ([64a5b70](https://github.com/dgreif/ring/commit/64a5b70120c895c59a8db6934009d987d8bb61d6))
- log wiki link for ffmpeg errors ([c453462](https://github.com/dgreif/ring/commit/c453462bc618c27635b5b1a2bebc4e03a27d09ea))

### [6.1.1](https://github.com/dgreif/ring/compare/v6.1.0...v6.1.1) (2020-01-24)

### Bug Fixes

- use lower of dual battery values instead of average ([3109ff2](https://github.com/dgreif/ring/commit/3109ff268a95f3672fde22b3fe0bab7bcad2e11b)), closes [#206](https://github.com/dgreif/ring/issues/206)

## [6.1.0](https://github.com/dgreif/ring/compare/v6.0.3...v6.1.0) (2020-01-21)

### Features

- handle cameras with two battery slots ([0f6b0c5](https://github.com/dgreif/ring/commit/0f6b0c5f5af5757c593ab14a5b5afc058dd5cd9f))

### [6.0.3](https://github.com/dgreif/ring/compare/v6.0.2...v6.0.3) (2020-01-18)

### Bug Fixes

- better logging for common errors ([74b94dc](https://github.com/dgreif/ring/commit/74b94dc928150155e06a1ea02d44706e19c9a8b7))

### [6.0.2](https://github.com/dgreif/ring/compare/v6.0.1...v6.0.2) (2020-01-17)

### [6.0.1](https://github.com/dgreif/ring/compare/v6.0.0...v6.0.1) (2020-01-17)

### Bug Fixes

- remove `dotenv/config` from cli tools ([c3f169e](https://github.com/dgreif/ring/commit/c3f169e750805e44ba3350f72fe2f8e5338814bc))

## [6.0.0](https://github.com/dgreif/ring/compare/v5.13.1...v6.0.0) (2020-01-17)

### ⚠ BREAKING CHANGES

- **homebridge:** Conversion step to change from `homebridge-ring-alarm` to `homebridge-ring` has been removed. If you are updating from v2, please first upgrade to version `5.13.1` before upgrading to version 6+
- **api:** api.getHistory has been removed in favor of location.getCameraEvents
- **api:** location.getEvents has been replaced with location.getCameraEvents
- **api:** camera.getHistory has been replaced with camera.getEvents
- **api:** camera.getRecording has been renamed to camera.getRecordingUrl and takes a second optional param `{ transcoded: true }` instead of `true`. This allows for additional options if we decide to add any down the road
- Node.js 10+ now required

### Features

- `ring-device-data-cli` for discovering new device types and data structures ([de3c23a](https://github.com/dgreif/ring/commit/de3c23a4769403f40cf8f491ff9278d37be4236d))
- **api:** updated history/event methods for locations and cameras ([e415605](https://github.com/dgreif/ring/commit/e415605d8f4e96386d416efa783f541ab524a3e7))

- **homebridge:** remove v3 conversion step to update homebridge plugin name ([c6c6057](https://github.com/dgreif/ring/commit/c6c605715f7115af16525b2cf410e94612f2dd9e))
- update dependencies ([3e9ce7e](https://github.com/dgreif/ring/commit/3e9ce7e37ec1b40b556e56dca5445d2e3d984903))

### [5.13.1](https://github.com/dgreif/ring/compare/v5.13.0...v5.13.1) (2020-01-15)

### Bug Fixes

- handle delayed and expired dings when starting live video ([b6c4460](https://github.com/dgreif/ring/commit/b6c4460468ac5aa8e5085b51020d288058923e5d)), closes [#211](https://github.com/dgreif/ring/issues/211) [#157](https://github.com/dgreif/ring/issues/157) [#106](https://github.com/dgreif/ring/issues/106)
- handle live stream for battery cameras ([8c74a23](https://github.com/dgreif/ring/commit/8c74a2343aa1aeb0954c36f37f0318ea08aff634))

## [5.13.0](https://github.com/dgreif/ring/compare/v5.13.0-alpha.0...v5.13.0) (2020-01-11)

### Bug Fixes

- automatically subscribe cameras to motion and dings ([7bf4260](https://github.com/dgreif/ring/commit/7bf4260a7056a8eea87becd92d156fff914c45e5)), closes [#210](https://github.com/dgreif/ring/issues/210)
- get or create active ding via new live_view endpoint ([4fb837e](https://github.com/dgreif/ring/commit/4fb837e1647c9bbc629cdf236680376d6451e546))

## [5.13.0-alpha.0](https://github.com/dgreif/ring/compare/v5.12.1...v5.13.0-alpha.0) (2020-01-05)

### Features

- configurable external port range ([a5255f8](https://github.com/dgreif/ring/commit/a5255f89b36a5b15b24164270058e3d9f2e43073))

### [5.12.1](https://github.com/dgreif/ring/compare/v5.12.0...v5.12.1) (2020-01-02)

### Bug Fixes

- use default gateway when opening live stream port ([be2cfe1](https://github.com/dgreif/ring/commit/be2cfe1afa40100f387e295b37a49f0e98cb4e82)), closes [#191](https://github.com/dgreif/ring/issues/191)

## [5.12.0](https://github.com/dgreif/ring/compare/v5.11.0...v5.12.0) (2019-12-20)

### Features

- **api:** option to get transcoded recordings ([10a85da](https://github.com/dgreif/ring/commit/10a85da41a869530007313c34c0f36eaa03b9b88)), closes [#204](https://github.com/dgreif/ring/issues/204)

## [5.11.0](https://github.com/dgreif/ring/compare/v5.11.0-alpha.1...v5.11.0) (2019-12-20)

### Bug Fixes

- **homebridge:** use occupancy sensor for freeze sensors ([c488820](https://github.com/dgreif/ring/commit/c488820035aeea3b390c745c09c50cd43d429207))

## [5.11.0-alpha.1](https://github.com/dgreif/ring/compare/v5.11.0-alpha.0...v5.11.0-alpha.1) (2019-12-18)

### Features

- **homebridge:** log hidden accessories ([ae841fb](https://github.com/dgreif/ring/commit/ae841fb4b79dce09e7a5a835335920840b8b7cbd))

## [5.11.0-alpha.0](https://github.com/dgreif/ring/compare/v5.10.0...v5.11.0-alpha.0) (2019-12-13)

### Features

- **homebridge:** flood/freeze and freeze sensors ([5ae4367](https://github.com/dgreif/ring/commit/5ae43678b23fa38a67f2c20916c284021615990c))

## [5.10.0](https://github.com/dgreif/ring/compare/v5.9.1...v5.10.0) (2019-11-30)

### Features

- `hideUnsupportedServices` option ([3c9e456](https://github.com/dgreif/ring/commit/3c9e456a0c8a43ac22cc9a407a845864cbdb128e)), closes [#169](https://github.com/dgreif/ring/issues/169) [#187](https://github.com/dgreif/ring/issues/187)

### Bug Fixes

- remove overlapping service check except during debug ([b7390dc](https://github.com/dgreif/ring/commit/b7390dc73d28190435b613661c0fddb00e475b16)), closes [#175](https://github.com/dgreif/ring/issues/175) [#190](https://github.com/dgreif/ring/issues/190)

### [5.9.1](https://github.com/dgreif/ring/compare/v5.9.0...v5.9.1) (2019-11-01)

### Bug Fixes

- **homebridge:** prevent overlapping camera switch services ([c59623e](https://github.com/dgreif/ring/commit/c59623e))

## [5.9.0](https://github.com/dgreif/ring/compare/v5.8.2...v5.9.0) (2019-10-16)

### Bug Fixes

- **homebridge:** change email & password field types in config.schema.json ([c065449](https://github.com/dgreif/ring/commit/c065449))

### Features

- **homebridge:** in-home doorbell switch for equipped doorbell cameras ([#152](https://github.com/dgreif/ring/issues/152)) ([3537646](https://github.com/dgreif/ring/commit/3537646))

### [5.8.2](https://github.com/dgreif/ring/compare/v5.8.1...v5.8.2) (2019-10-04)

### Bug Fixes

- additional logging on auth failure ([45ed068](https://github.com/dgreif/ring/commit/45ed068))

### [5.8.1](https://github.com/dgreif/ring/compare/v5.8.0...v5.8.1) (2019-10-04)

### Bug Fixes

- correctly handle unknown model with battery ([d2da0f2](https://github.com/dgreif/ring/commit/d2da0f2))

## [5.8.0](https://github.com/dgreif/ring/compare/v5.7.0...v5.8.0) (2019-10-03)

### Features

- add new camera models ([b5e3591](https://github.com/dgreif/ring/commit/b5e3591))
- fallback check for camera battery if unknown model ([5910524](https://github.com/dgreif/ring/commit/5910524))
- **homebridge:** add logging for camera motion/doorbell events ([b4af8a0](https://github.com/dgreif/ring/commit/b4af8a0))

## [5.7.0](https://github.com/dgreif/ring/compare/v5.6.2...v5.7.0) (2019-09-17)

### Features

- **api:** location.getAlarmMode() to get current alarm mode ([248fccc](https://github.com/dgreif/ring/commit/248fccc))

### [5.6.2](https://github.com/dgreif/ring/compare/v5.6.1...v5.6.2) (2019-09-05)

### Bug Fixes

- use consistent `hardware_id` to avoid breaking Ring app session ([75f4b4a](https://github.com/dgreif/ring/commit/75f4b4a))

### [5.6.1](https://github.com/dgreif/ring/compare/v5.6.0...v5.6.1) (2019-08-24)

### Bug Fixes

- **homebridge:** keep `refreshToken` up to date in config.json ([6719e4a](https://github.com/dgreif/ring/commit/6719e4a)), closes [#109](https://github.com/dgreif/ring/issues/109)
- remove ffmpeg listeners with node 8 compatible method ([96c27ac](https://github.com/dgreif/ring/commit/96c27ac))

## [5.6.0](https://github.com/dgreif/ring/compare/v5.5.1...v5.6.0) (2019-08-24)

### Features

- **homebridge:** audio in camera streams ([22ed836](https://github.com/dgreif/ring/commit/22ed836))

### [5.5.1](https://github.com/dgreif/ring/compare/v5.5.0...v5.5.1) (2019-08-10)

### Bug Fixes

- **homebridge:** remove debug code that removes all devices ([d4cce8a](https://github.com/dgreif/ring/commit/d4cce8a))

## [5.5.0](https://github.com/dgreif/ring/compare/v5.4.1...v5.5.0) (2019-08-10)

### Features

- **homebridge:** panic buttons for burglar and fire ([c87a83a](https://github.com/dgreif/ring/commit/c87a83a)), closes [#83](https://github.com/dgreif/ring/issues/83)

### [5.4.1](https://github.com/dgreif/ring/compare/v5.4.0...v5.4.1) (2019-08-10)

### Bug Fixes

- improved snapshot timing for battery cameras ([8fabd14](https://github.com/dgreif/ring/commit/8fabd14))

## [5.4.0](https://github.com/dgreif/ring/compare/v5.3.1...v5.4.0) (2019-08-08)

### Bug Fixes

- **homebridge:** automatically prune unused services ([6496aa1](https://github.com/dgreif/ring/commit/6496aa1))

### Features

- **homebridge:** add support for fans ([#94](https://github.com/dgreif/ring/issues/94)) ([15cca9a](https://github.com/dgreif/ring/commit/15cca9a))

### [5.3.1](https://github.com/dgreif/ring/compare/v5.3.0...v5.3.1) (2019-08-07)

### Bug Fixes

- **homebridge:** handle missing snapshots and offline cameras ([adc08f6](https://github.com/dgreif/ring/commit/adc08f6)), closes [#92](https://github.com/dgreif/ring/issues/92)

## [5.3.0](https://github.com/dgreif/ring/compare/v5.2.0...v5.3.0) (2019-08-01)

### Features

- **homebridge:** more detailed logging ([6c2021e](https://github.com/dgreif/ring/commit/6c2021e))

## [5.2.0](https://github.com/dgreif/ring/compare/v5.1.0...v5.2.0) (2019-08-01)

### Features

- **homebridge:** include changelog for homebridge ui ([46387a5](https://github.com/dgreif/ring/commit/46387a5)), closes [#86](https://github.com/dgreif/ring/issues/86)

## [5.1.0](https://github.com/dgreif/ring/compare/v5.0.0...v5.1.0) (2019-08-01)

### Features

- **homebridge:** config schema for homebridge settings ui ([56011e3](https://github.com/dgreif/ring/commit/56011e3)), closes [#86](https://github.com/dgreif/ring/issues/86)

## [5.0.0](https://github.com/dgreif/ring/compare/v4.5.2...v5.0.0) (2019-08-01)

### Build System

- conventional github releases ([907fc73](https://github.com/dgreif/ring/commit/907fc73))

### Features

- negotiate port mappings to get through more NAT setups ([2f1899b](https://github.com/dgreif/ring/commit/2f1899b))
- sip streaming api ([#88](https://github.com/dgreif/ring/issues/88)) ([a00fe31](https://github.com/dgreif/ring/commit/a00fe31))

### BREAKING CHANGES

- `SipSession` api has changed and now exposes `Observable`s for RTP packets on `audioStream` and `videoStream`

### [4.5.2](https://github.com/dgreif/ring/compare/v4.5.1...v4.5.2) (2019-07-29)

### Bug Fixes

- **homebridge:** add https fallback for getting public ip ([916014c](https://github.com/dgreif/ring/commit/916014c)), closes [#81](https://github.com/dgreif/ring/issues/81)

### [4.5.1](https://github.com/dgreif/ring/compare/v4.5.0...v4.5.1) (2019-07-29)

### Bug Fixes

- **homebridge:** use correct service for on/off switch ([edba85c](https://github.com/dgreif/ring/commit/edba85c)), closes [#75](https://github.com/dgreif/ring/issues/75)

## [4.5.0](https://github.com/dgreif/ring/compare/v4.4.1...v4.5.0) (2019-07-28)

### Features

- **homebridge:** inform HomeKit of failure to arm if bypass required ([e53d317](https://github.com/dgreif/ring/commit/e53d317)), closes [#1](https://github.com/dgreif/ring/issues/1)

### [4.4.1](https://github.com/dgreif/ring/compare/v4.4.0...v4.4.1) (2019-07-28)

### Bug Fixes

- use correct `to` for sip response to keep stream alive ([c205ab2](https://github.com/dgreif/ring/commit/c205ab2))

## [4.4.0](https://github.com/dgreif/ring/compare/v4.3.2...v4.4.0) (2019-07-27)

### Features

- **homebridge:** add single-level switch ([18f817a](https://github.com/dgreif/ring/commit/18f817a)), closes [#75](https://github.com/dgreif/ring/issues/75)

### [4.3.2](https://github.com/dgreif/ring/compare/v4.3.1...v4.3.2) (2019-07-27)

### Bug Fixes

- **homebridge:** return stale snapshots for battery cameras immediately ([2482788](https://github.com/dgreif/ring/commit/2482788)), closes [#38](https://github.com/dgreif/ring/issues/38)
- **homebridge:** use stun as fallback for getting public ip ([5f8c3f5](https://github.com/dgreif/ring/commit/5f8c3f5))

### [4.3.1](https://github.com/dgreif/ring/compare/v4.3.0...v4.3.1) (2019-07-26)

### Bug Fixes

- **homebridge:** log errors from stream prep ([9c268b8](https://github.com/dgreif/ring/commit/9c268b8))
- **homebridge:** use random open ports for RTP proxy ([f55b1ee](https://github.com/dgreif/ring/commit/f55b1ee))

## [4.3.0](https://github.com/dgreif/ring/compare/v4.2.3...v4.3.0) (2019-07-26)

### Features

- live camera streams ([229f621](https://github.com/dgreif/ring/commit/229f621)), closes [#35](https://github.com/dgreif/ring/issues/35)

### [4.2.3](https://github.com/dgreif/ring/compare/v4.2.2...v4.2.3) (2019-07-22)

### Bug Fixes

- revert snapshot resizing ([4a024e3](https://github.com/dgreif/ring/commit/4a024e3)), closes [#73](https://github.com/dgreif/ring/issues/73)

### [4.2.2](https://github.com/dgreif/ring/compare/v4.2.1...v4.2.2) (2019-07-21)

### [4.2.1](https://github.com/dgreif/ring/compare/v4.2.0...v4.2.1) (2019-07-17)

### Bug Fixes

- handle 401 response for sessions ([49b7f38](https://github.com/dgreif/ring/commit/49b7f38))

## [4.2.0](https://github.com/dgreif/ring/compare/v4.1.0...v4.2.0) (2019-07-16)

### Features

- ring-auth-cli for 2fa refresh token ([69c6a3e](https://github.com/dgreif/ring/commit/69c6a3e)), closes [#39](https://github.com/dgreif/ring/issues/39)

## [4.1.0](https://github.com/dgreif/ring/compare/v4.0.7...v4.1.0) (2019-07-16)

### Features

- **homebridge:** `hideCameraSirenSwitch` option ([12fddbf](https://github.com/dgreif/ring/commit/12fddbf)), closes [#66](https://github.com/dgreif/ring/issues/66)

### [4.0.7](https://github.com/dgreif/ring/compare/v4.0.6...v4.0.7) (2019-07-15)

### Bug Fixes

- **homebridge:** handle charging battery status for base station ([d22ccac](https://github.com/dgreif/ring/commit/d22ccac)), closes [#65](https://github.com/dgreif/ring/issues/65)

### [4.0.6](https://github.com/dgreif/ring/compare/v4.0.5...v4.0.6) (2019-07-15)

### Bug Fixes

- **homebridge:** correct charging and battery level for base station ([e7beb8b](https://github.com/dgreif/ring/commit/e7beb8b)), closes [#65](https://github.com/dgreif/ring/issues/65)

### [4.0.5](https://github.com/dgreif/ring/compare/v4.0.4...v4.0.5) (2019-07-15)

### Bug Fixes

- better snapshot waiting logic ([9e97fec](https://github.com/dgreif/ring/commit/9e97fec)), closes [#64](https://github.com/dgreif/ring/issues/64)

### [4.0.4](https://github.com/dgreif/ring/compare/v4.0.3...v4.0.4) (2019-07-15)

### Bug Fixes

- avoid creating new sessions unless necessary ([7b76147](https://github.com/dgreif/ring/commit/7b76147))

### [4.0.3](https://github.com/dgreif/ring/compare/v4.0.2...v4.0.3) (2019-07-14)

### Bug Fixes

- **homebridge:** assume slow snapshots for all battery camera models ([9f4b9d1](https://github.com/dgreif/ring/commit/9f4b9d1))

### [4.0.2](https://github.com/dgreif/ring/compare/v4.0.1...v4.0.2) (2019-07-12)

### Bug Fixes

- expect slow snapshots for Door View Cam ([2bed6aa](https://github.com/dgreif/ring/commit/2bed6aa)), closes [#56](https://github.com/dgreif/ring/issues/56)

### Build System

- **deps:** bump lodash from 4.17.11 to 4.17.14 ([42f654f](https://github.com/dgreif/ring/commit/42f654f))
- **deps:** bump lodash.template from 4.4.0 to 4.5.0 ([199b346](https://github.com/dgreif/ring/commit/199b346))

### [4.0.1](https://github.com/dgreif/ring/compare/v4.0.0...v4.0.1) (2019-07-12)

### Bug Fixes

- update dependencies to remove lodash vulnerability ([fb88070](https://github.com/dgreif/ring/commit/fb88070))

## [4.0.0](https://github.com/dgreif/ring/compare/v3.9.0...v4.0.0) (2019-07-12)

### Bug Fixes

- match ring app 2fa headers ([237e651](https://github.com/dgreif/ring/commit/237e651))
- match ring app polling delay for dings ([b567be7](https://github.com/dgreif/ring/commit/b567be7))

### Features

- rename npm modules to match functionality ([8e7c387](https://github.com/dgreif/ring/commit/8e7c387))

### BREAKING CHANGES

- `homebridge-ring-alarm` renamed to `homebridge-ring`. The config for homebridge should now be `"platform": "Ring"` instead of `"platform": "RingAlarm"`. This config change will happen automatically the first time you start homebridge with the new version, but it will cause homebridge to error out after the config is changed. You will see a log that the config has changed and you can restart homebridge.
- `@dgreif/ring-alarm` renamed to `ring-client-api`. The exported class is now `RingApi` instead of `RingAlarmApi`. Proper usage now looks like `import { RingApi } from "ring-client-api"`.

## [3.9.0](https://github.com/dgreif/ring/compare/v3.8.1...v3.9.0) (2019-07-07)

### Features

- 2fa support ([8e3cb7f](https://github.com/dgreif/ring/commit/8e3cb7f)), closes [#26](https://github.com/dgreif/ring/issues/26) [#39](https://github.com/dgreif/ring/issues/39)
- refresh tokens ([4e78cb5](https://github.com/dgreif/ring/commit/4e78cb5))

### [3.8.1](https://github.com/dgreif/ring/compare/v3.8.0...v3.8.1) (2019-07-05)

### Bug Fixes

- **homebridge:** correctly remove existing services based on hide config ([50b9937](https://github.com/dgreif/ring/commit/50b9937))

## [3.8.0](https://github.com/dgreif/ring/compare/v3.7.2...v3.8.0) (2019-07-05)

### Features

- **homebridge:** `hideCameraMotionSensor` option ([94735cf](https://github.com/dgreif/ring/commit/94735cf)), closes [#54](https://github.com/dgreif/ring/issues/54)

### [3.7.2](https://github.com/dgreif/ring/compare/v3.7.1...v3.7.2) (2019-07-05)

### Bug Fixes

- identify `authorized_doorbots` as doorbell cameras ([1fd8f03](https://github.com/dgreif/ring/commit/1fd8f03))

### [3.7.1](https://github.com/dgreif/ring/compare/v3.7.0...v3.7.1) (2019-07-03)

### Bug Fixes

- **homebridge:** allow stale snapshots for doorbell_v3 cameras ([66f5fe4](https://github.com/dgreif/ring/commit/66f5fe4))
