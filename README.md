<p align="center">
  <img alt="Ring Secure Video" src="https://raw.githubusercontent.com/zmanuel1234/homebridge-ring-secure-video/main/branding/homebridge-ring-secure-video.svg" width="150">
</p>

# homebridge-ring-secure-video

[![npm](https://img.shields.io/npm/v/homebridge-ring-secure-video)](https://www.npmjs.com/package/homebridge-ring-secure-video)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-ring-secure-video)](https://www.npmjs.com/package/homebridge-ring-secure-video)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-ring-secure-video.json&style=flat&logo=homebridge&logoColor=white)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![CI](https://github.com/zmanuel1234/homebridge-ring-secure-video/actions/workflows/ci.yml/badge.svg)](https://github.com/zmanuel1234/homebridge-ring-secure-video/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/zmanuel1234/homebridge-ring-secure-video)](LICENSE)
[![Sponsor](https://img.shields.io/badge/Sponsor-zmanuel1234-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/zmanuel1234)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-zmanuel-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/zmanuel)

`homebridge-ring-secure-video` builds on [`homebridge-ring`](https://github.com/dgreif/ring), the
original, verified Ring plugin by Dusty Greif, and adds HomeKit Secure Video (HKSV) recording for
Ring cameras and doorbells. It keeps homebridge-ring's support for the alarm, sensors, locks,
lights, cameras and doorbells, with the same settings, so everything comes from one Ring sign-in.
If you don't need HKSV recording or the other additions below, `homebridge-ring` remains a great
choice.

## What it adds to homebridge-ring

Everything `homebridge-ring` exposes is here too, with the same settings, plus:

- **HomeKit Secure Video recording** for Ring cameras and doorbells, with media profiles for small
  machines such as a Raspberry Pi (`media`).
- **Instant motion notifications** with HKSV on: an optional separate motion sensor per camera
  (`cameraMotionNotificationSensor`), so the Home app notifies without waiting for clip analysis.
- **Motion when Ring's push notifications fail**: motion from Ring's event history
  (`enableCameraMotionHistory`), checked often only until push is seen to work.
- **Automatic recovery when Ring stops sending push notifications** (`automaticSessionRefresh`),
  with an optional "Ring Session Refreshed" sensor (`sessionRefreshSensor`) to tell you.
- **A push connection that recovers quickly**: Ring's push client checks its connection every 60 s
  instead of every 5 minutes, so one a home router dropped silently is restored within about
  2 minutes.
- **A second visit is not missed**: a new Ring motion alert while the last one is still active
  (ring-client-api keeps each active for 65 s) is reported to HomeKit as new motion, so it is
  recorded and notified.
- **Ring Intercom Video** as a video doorbell camera (its snapshots are frames taken from its video on
  a ring and during live views, since Ring has none for it), and `homeKitAccessoryTag` to expose the same
  Ring device as a separate HomeKit accessory for testing.
- **Robustness**: one device or location that fails to set up doesn't stop the others; starting
  while Ring can't be reached is retried; a restarted child bridge uses the newest Ring token;
  config.json and the Ring identity are written so a power cut can't cut them short.

## Origin and Attribution

This is an independent project, not a GitHub fork and not maintained by the authors it builds on:

- [`homebridge-ring`](https://github.com/dgreif/ring) by Dusty Greif: this plugin's accessory code
  started from homebridge-ring 14.3.0, and it uses
  [`ring-client-api`](https://www.npmjs.com/package/ring-client-api) from npm (15.0.0) as a
  dependency.
- [`homebridge-ring-hksv`](https://github.com/trinityhades/homebridge-ring-hksv) by trinityhades:
  this plugin continues from its version 15.0.2 (HKSV recording pipeline, Ring Intercom Video).

Changes since then are listed in [CHANGELOG.md](CHANGELOG.md). Thanks to Dusty Greif, trinityhades
and all upstream contributors.

**Please report problems with this plugin
[here](https://github.com/zmanuel1234/homebridge-ring-secure-video/issues), not to dgreif/ring or
trinityhades.**

## Important Plugin Options

| Option | Purpose |
| --- | --- |
| `enableHksv` | Enables HKSV recording for eligible cameras; on by default, set `false` to turn it off |
| `media` | Recording profile (`media.profile`: `adaptive`, `lowPower` or `quality`) and optional recording settings (`media.recording`); see [Media configuration](#media-configuration) and [Recording codecs](#recording-codecs) |
| `enableCameraMotionHistory` | Allows camera motion to fall back to recent Ring event history if push notifications don't arrive. The history is checked every `cameraStatusPollingSeconds` until motion events turn out to come by push too, then every 5 minutes as a safety net (and frequently again once a push is missed, so motion can go unreported for up to 5 minutes after push stops working); disable to only trust push-triggered motion |
| `automaticSessionRefresh` | When Ring's event history shows motion that Ring sent no push notification for (3 events over at least 30 minutes, none pushed), refreshes the Ring API session by itself, as **Force Ring API Session Refresh** does (see Troubleshooting): a child bridge restarts for it, the main bridge does it at the next Homebridge restart. Events while motion is snoozed are not counted, nor, when the camera alerts for people only, events without a person. At most once a day, and no more after 2 refreshes that brought no motion push notification. Needs `enableCameraMotionHistory`. On by default; set `false` to turn it off, for example if Ring is set to send no motion alerts in some Modes or on a schedule |
| `sessionRefreshSensor` | Adds a "Ring Session Refreshed" contact sensor that opens after an automatic session refresh (10 s after the Home app is connected to it, within 3 minutes) and stays open for a day, also across restarts (which don't notify again). Turn on its notifications in the Home app (needs a home hub) to be told when to remove the older `homebridge-ring-secure-video` entry from Authorized Client Devices. Needs `automaticSessionRefresh`. Off by default |
| `restartBridgeWithoutHomeKitMinutes` | Minutes (10 to 1440) without any HomeKit connection to the bridge after which a child bridge restarts by itself, as restarting it by hand does, so that the home hub connects again (see [The Home app shows the Ring accessories as "No Response"](#the-home-app-shows-the-ring-accessories-as-no-response)). Needs a home hub (it acts only once the hub's connection has been seen), a child bridge, and Linux (as on a Raspberry Pi). Not during a recording or live view, at most once an hour, and no more after 2 restarts in a row that brought no connection, until one comes. Off by default |
| `disableHksvOnBattery` | Disables HKSV on cameras running on battery to reduce battery/network usage; wired battery models keep it. On by default |
| `hksvLiveViewers` | How many HomeKit devices can watch one camera's live view at once, for cameras with HKSV on (1–10, default 1). Viewers share one Ring call; each adds two small FFmpeg processes for its audio on the Homebridge host (video isn't re-encoded). With several viewers, talk-back comes from one at a time. Cameras without HKSV allow 10, as homebridge-ring does |
| `homeKitAccessoryTag` | Appends a tag to accessory names and HomeKit IDs so the same Ring device can be exposed as a distinct HomeKit accessory for debugging/testing |
| `hideDoorbellSwitch` / `hideCameraMotionSensor` / `hideCameraSirenSwitch` | Hides specific HomeKit-exposed services |
| `cameraMotionNotificationSensor` | Adds a separate "<camera> Motion" sensor per camera for instant motion notifications (see below) |
| `doorbellPressMotion` | For Ring doorbells with HKSV recording on: a press also turns on the camera's motion for as long as `motionClearSeconds` (30 seconds by default), so HKSV records the visitor even when Ring reported no motion (during a live view, or a quick press-and-leave). One recording per visit, not two. Notifications and automations on the camera's motion sensor also see it; the separate notification sensor does not. No effect with `hideCameraMotionSensor`. Off by default |
| `motionClearSeconds` | Seconds a camera's motion stays on after Ring's last motion alert (10–300, default 30). homebridge-ring keeps it on about 65 seconds, until Ring's alert expires; a shorter time lets HKSV start a new recording sooner, and "no motion for…" automations run sooner |
| `alarmModeChangeDelaySeconds` | Seconds an alarm mode chosen in HomeKit must stay unchanged before it is sent to Ring (0–5, default 1). A slider in a HomeKit app passes other modes on the way (Off to Home passes Away); only the mode it settles on is sent. A shorter delay shows the change sooner, but a slow drag could then send a mode passed on the way, such as Away. `0` sends each mode at once |
| `hideDeviceIds` | HomeKit IDs of devices to leave out of HomeKit (logged at every start). IDs copied from a `homebridge-ring` setup work too, except for cameras when `externalCameraIdSalt` is set |
| `motionForward` | Passes a Ring motion sensor's or camera's motion on to a motion input of another plugin, which listens on `motionForwardSocket`; see [Passing motion to another plugin](#passing-motion-to-another-plugin) |
| `motionForwardSocket` | The socket of the plugin that receives `motionForward`'s motion: absolute, or relative to Homebridge's storage folder. No default |
| `showPanicButtons` | Adds panic switches (use with caution) |
| `ffmpegPath` | Override FFmpeg binary path |
| `debug` | Enables additional logging |
| `disableLogs` | Disables plugin logging |

Setting the alarm to Off from HomeKit (the Home app, Siri, or an automation or scene) also stops a fire, CO or panic alarm, or the siren, going off while the alarm is already disarmed, as with `homebridge-ring`.

## Passing motion to another plugin

A Ring motion sensor or camera can tell another Homebridge plugin when it sees motion, for example so that the other plugin turns a light on by it. This needs no Home automation, and it only reads: the Ring sensors keep working for Ring's alarm and for HomeKit as before. The same Ring login is used, so Ring is not asked to sign in a second time.

The other plugin has to listen for it (see [For plugin authors](#for-plugin-authors) below). Its documentation gives the socket to use and how to add a *motion input*, a name that motion is passed to. One that listens is [homebridge-brilliant-local](https://github.com/zmanuel1234/homebridge-brilliant-local) (0.2.11 or later), on `brilliant-local/motion-input.sock`.

1. In the other plugin, add a motion input (for example `Hallway Ring`) as its documentation says, and restart it.
2. Here, under **Pass Motion to Another Plugin** on the Settings tab, set **Socket of the Other Plugin** (`motionForwardSocket`) to the path that plugin gives: absolute, or relative to Homebridge's storage folder. There is no default: nothing is passed on until it is set.
3. Open the **Devices** tab of the plugin's settings. It lists every Ring device the plugin found at its last start, with the ID the log shows. Under each motion sensor, camera and doorbell, type the input's name and click **Add** (a device can have several inputs; **Remove** takes one away). Each change is saved at once. Restart the Ring bridge. (The Devices tab is filled after the plugin has started once.)

You can also add the lines by hand. A device is its name in Ring, its ID from the Devices tab or the log (this survives renaming the sensor in Ring), or its Ring ID:

```json
{
  "platform": "Ring Secure Video",
  "motionForwardSocket": "other-plugin/motion-input.sock",
  "motionForward": [
    { "device": "Hallway Motion", "input": "Hallway Ring" }
  ]
}
```

- Each time the device starts to see motion, one short message goes to that socket. It holds the input's name, nothing else.
- The Devices tab also shows which devices are hidden from HomeKit (see `hideDeviceIds`), so it tells you what an unknown ID in that list is.
- It works for motion sensors and for cameras and doorbells (their motion). A sensor hidden from HomeKit with `hideDeviceIds` is still passed on.
- It is best effort and silent: if nothing listens on the socket, nothing happens, and the log says so once. Lines without a socket set, and a line whose device isn't found, are reported at start. A Unix socket path can be at most about 100 characters long.
- Both plugins must run as the same user, which is the normal case. A different bridge or child bridge is fine.

### For plugin authors

To receive motion, listen on a Unix domain socket (a named pipe on Windows) and tell your users its path. For each motion that starts, this plugin connects, writes one line of JSON ending in a newline, `{"input":"<name>"}`, and waits up to two seconds for one line back:

| Answer | Meaning |
| --- | --- |
| `ok` | Taken |
| `unknown input` | No input of that name (logged once, as a warning) |
| `not ready` | Not ready yet (logged once) |
| `busy` | Not taken this time; not logged |
| `bad request` | The line wasn't understood (logged once) |

Anything else, no answer, or no socket counts as nothing listening (logged once, until a message gets through). Motion for the same input within a second (from one device or several) sends one message. When a motion sensor's motion ends (for an input fed by several sensors, when the last of them ends), it sends `{"cleared":"<name>"}` the same way (cameras send no end: Ring only tells of their motion starting). Nothing is logged about the answer to an end; if it is `bad request` (a listener that doesn't know ends), no more ends are sent to that input until Homebridge restarts. A listener that doesn't want ends can simply answer `bad request`. Keep the socket private to the Homebridge user (for example in a folder of your own in the storage folder, mode 0700, with the socket itself 0600), as anything that can write to it can report motion.

## Media configuration

Recording is set up in `media` ("Recording Settings" in the plugin settings). The media engine
keeps the Ring call separate from each live-view and recording FFmpeg process. Set
`media.profile` to `adaptive` (default), `lowPower` or `quality`. Advanced settings live in
`media.recording`; each is validated, and an unusable value is ignored with a warning. Set
`media.recording.maxDurationSeconds` to change its safety cap (default 180 seconds; HomeKit
normally ends a recording itself when motion stops), or to `0` to disable it.

### Camera architecture (`media.architecture`)

With Homebridge 2.6.0+ and HAP-NodeJS 2.4.0+, the plugin supports both camera forms:

- **`legacy` (default):** Traditional `CameraStreamingDelegate` / `CameraRecordingDelegate` (H.264 + Opus live view, H.264 + AAC-LC HKSV recording). Works on all iOS versions and low-power hosts.
- **`modern` (experimental, opt-in):** Uses HAP-NodeJS 2.4.0's `cameraCapabilities` API (multi-tier on-demand HEVC + Opus fMP4 streaming, library-managed WebRTC remote views, library-managed mute/recording/upload, and `onCameraProblem` reporting). Requires Node.js `^22.20.0 || ^24.0.0 || ^26.0.0` and an iOS 27+ home hub.

All modern tiers stay on demand (`keepRunning: false`, no continuous prebuffer) so Ring cloud calls are never held open around the clock. `adaptive` and `quality` advertise 3 tiers (1080p30, 720p30, 360p15); `lowPower` uses a single `960x540@20fps` tier to avoid overloading low-power CPUs without hardware HEVC encoding. When Ring's answered SDP negotiates HEVC (`H265`/`HEVC`), video is copied without re-encoding; otherwise FFmpeg transcodes using `hevc_v4l2m2m` (Linux with usable V4L2 encoder), `hevc_videotoolbox` (macOS), or `libx265` (CPU-intensive on small hosts like a Raspberry Pi).

The plugin falls back to `legacy` automatically if HAP-NodeJS is older than 2.4.0, if `hideCameraMotionSensor` is enabled alongside HKSV (HAP-NodeJS requires a motion sensor for non-doorbell modern cameras that record), or if controller construction throws. Changing between `legacy` and `modern`, or toggling recording on/off, requires a Homebridge restart; other runtime option changes can use `accessory.replaceController()` via `Camera.replaceConfiguration()`.

> Note: Modern mode startup, snapshots, live view, and motion detection have been tested on tvOS 27+ / iOS 27+ with H.264 Ring cameras (`libx265` software transcoding). End-to-end HKSV3 clip playback in Home, cellular/WebRTC remote viewing, two-way audio, native Ring HEVC passthrough (`video=copy`), and hardware HEVC encoders (`hevc_videotoolbox` / `hevc_v4l2m2m`) still need verification.

### Settings removed in 1.0.0

The flat recording settings from earlier versions were removed in 1.0.0; `media` replaces each
of them, with the same allowed values (except `hksvPerformanceMode`, whose values are renamed as
shown). A removed setting left in a config is ignored, and the log says which one and what
replaces it: move its value there if it isn't set there yet, then delete it in the JSON editor.
Without `media.profile`, the profile is `adaptive`, so a config that only had
`"hksvPerformanceMode": "rpi"` needs `"media": { "profile": "lowPower" }`.

| Removed setting | Use instead |
| --- | --- |
| `hksvPerformanceMode` (`balanced`, `rpi`, `quality`) | `media.profile` (`adaptive`, `lowPower`, `quality`) |
| `cameraVideoCodec` | `media.recording.codec` |
| `hksvVideoBitrateKbps` / `hksvVideoMaxBitrateKbps` / `hksvVideoBufferSizeKbps` | `media.recording.bitrateKbps` / `maxBitrateKbps` / `bufferSizeKbps` |
| `hksvVideoCrf` / `hksvVideoPreset` | `media.recording.crf` / `preset` |
| `hksvVideoKeyframeInterval` | `media.recording.keyframeInterval` |
| `hksvPrebufferLengthMs` / `hksvFragmentLengthMs` | `media.recording.prebufferLengthMs` / `fragmentLengthMs` |
| `hksvMaxRecordingSeconds` | `media.recording.maxDurationSeconds` |
| `hksvMaxQueuedBytes` / `hksvMaxConcurrentRecordings` | `media.recording.maxQueuedBytes` / `maxConcurrentRecordings` |

`media.recording.rateControl` (`vbr` or `cbr`) had no flat setting.

## Requirements

- Node.js 22 (22.19 or later), 24 or 26.
- Homebridge 2 (2.0.0 or later); tested with 2.5.

## Installation

Use one Ring plugin per Homebridge: this plugin includes homebridge-ring's devices, so if you
already use `homebridge-ring` or `homebridge-ring-hksv`, disable it before enabling this one.
With both running, each device would show up twice in the Home app and both would answer Ring's
events. The settings have the same names, so your `homebridge-ring`
settings and refresh token can be copied into this plugin's platform block (keeping
`"platform": "Ring Secure Video"`, not `homebridge-ring`'s `"Ring"`).

If Homebridge is installed globally:

```bash
npm i -g homebridge-ring-secure-video
```

To try a beta, install the `beta` tag instead:

```bash
npm i -g homebridge-ring-secure-video@beta
```

## Basic Configuration

Use Homebridge UI (`homebridge-config-ui-x`) when possible.

Add a platform block with your Ring refresh token:

```json
{
  "platform": "Ring Secure Video",
  "refreshToken": "your-refresh-token"
}
```

If you need Home app to treat the same physical Ring device as a different HomeKit accessory, add a `homeKitAccessoryTag`:

```json
{
  "platform": "Ring Secure Video",
  "refreshToken": "your-refresh-token",
  "homeKitAccessoryTag": "Debug Home A"
}
```

Changing `homeKitAccessoryTag` updates both the exposed accessory name and the generated HomeKit identity, which changes the advertised MAC-style identifier shown during manual camera pairing.

## HKSV Status

Behavior may vary by camera model, wired vs battery power, Ring API changes, and FFmpeg
environment.

Tested: complete HomeKit clips from a Ring Video Doorbell 3 Plus on a Raspberry Pi 4 (Node 22,
Homebridge 2.5) with each of `copy`, `h264_v4l2m2m` and `libx264` (see below). The HKSV fork this
continues reported 3 cameras on an M4 Mac mini. Not tested here: other Ring cameras, battery
cameras, Ring Intercom Video and `h264_videotoolbox`. Please
[report](https://github.com/zmanuel1234/homebridge-ring-secure-video/issues) how it works with
your setup.

Recordings follow the frame rate and audio format HomeKit asks for, and include audio only when
**Record Audio** is on in the camera's settings in the Home app.

While a live view of the camera is open in the Home app, Ring reports no motion for it: its Event
History shows only the live view (probably also with a live view in the Ring app; not tested). So
no motion event, motion notification or HKSV recording starts during a live view (with Ring
Protect, Ring may still save the live view itself). Once the live view is closed, motion is
reported again. Opening a live view doesn't cut off an HKSV recording that is already running
(both share one Ring connection), but that recording still ends as usual once its motion ends.
With `doorbellPressMotion` on, a doorbell press during a live view still starts a recording:
tested with a Ring Video Doorbell 3 Plus, both with a live view open in the Home app and with one
opened outside the plugin, through Ring (a Brilliant panel's Ring integration). Ring delivered the
press each time, and HomeKit asked for the recording 2 to 3 seconds after the press reached the
plugin. The clip starts only once Ring's video arrives, and the plugin keeps no video from before
an event, so the moment of the press itself isn't in the clip.

With recording on, the Home app notifies about a camera's motion only after its home hub has
analysed the clip, which can be late or never. For a notification as soon as Ring reports
motion, turn on `cameraMotionNotificationSensor`: each camera gets a separate "<camera> Motion"
sensor on this plugin's bridge. If the bridge isn't in the Home app yet, add it with its pairing
code, then turn on notifications in the sensor's settings (and, if you like, turn off the
camera's own Activity Notifications to avoid two alerts).

For fast-motion pixelation or stuttering in HKSV recordings with an encoder (not `copy`), try
increasing `media.recording.bitrateKbps` first. On Apple Silicon Macs, `"codec":
"h264_videotoolbox"` should reduce CPU load by using the hardware encoder (not verified in this
fork).

### Recording codecs

Only HKSV recordings are encoded; live view passes Ring's video through. `media.recording.codec`
chooses how:

| Codec | What it does | CPU |
| --- | --- | --- |
| `copy` | Records Ring's H.264 as received, without re-encoding (Ring's own picture) | Least |
| `h264_v4l2m2m` | Raspberry Pi 4 hardware encoder (the Pi 5 has none) | Low to medium: Ring's video is still decoded and scaled in software |
| `h264_videotoolbox` | Mac hardware encoder (not verified in this fork) | Low |
| `libx264` | Software encoder, with the most control over quality | Most |
| `auto` | Picks one of the above, see below | |

`copy` works when Ring's stream meets HomeKit's recording requirements, as it does for the
Doorbell 3 Plus; if clips from another camera don't appear or don't play, choose an encoder.
`bitrateKbps`, `maxBitrateKbps`, `bufferSizeKbps`, `rateControl` and `keyframeInterval` apply to
all encoders; `preset` and `crf` (the latter only with `vbr`) apply only to `libx264`. `copy`
ignores all of them. The Pi's hardware encoder uses `bitrateKbps` and `keyframeInterval`;
`rateControl` likely makes little difference there.

#### What `auto` picks

`auto` is the default, except in the `lowPower` profile, whose default is `copy`.

| Profile (`media.profile`) | `auto` picks |
| --- | --- |
| `lowPower` | `copy` |
| `adaptive` (default) or `quality` | `h264_v4l2m2m` on Linux with a usable video encoder device (Raspberry Pi 4), else `h264_videotoolbox` on a Mac, else `libx264` |

A hardware encoder is picked only if the FFmpeg that records has it and the computer has the
hardware: `h264_v4l2m2m` needs a Linux video encoder device that Homebridge can open (the Pi 4's
`bcm2835-codec-encode`), so a Raspberry Pi 5, a PC or a NAS gets `libx264`, as does Docker unless
the device is passed through. The log shows the choice for each recording:
`Starting HKSV recording pipeline ... video=<codec>`. If FFmpeg doesn't answer when asked which
encoders it has, an error is logged (the first time) and `auto` records with `libx264` until FFmpeg
is asked again, at the first recording after 5 minutes.

#### Settings verified on a Raspberry Pi 4

Raspberry Pi 4, Ring Video Doorbell 3 Plus (wired), Homebridge 2.5, Node 22, FFmpeg from
ffmpeg-for-homebridge. HomeKit asked for 1280x720 at 30 fps with 4-second fragments; every
setting below gave complete clips that play fully in the Home app.

| Codec | `media` settings | Notes |
| --- | --- | --- |
| `copy` | `{ "profile": "lowPower", "recording": { "codec": "copy" } }` | Least CPU, most natural picture; the recommended start on a Pi |
| `h264_v4l2m2m` | `{ "profile": "lowPower", "recording": { "codec": "h264_v4l2m2m", "bitrateKbps": 1500, "keyframeInterval": 30 } }` | FFmpeg used about 75% of one of the Pi's four cores while recording |
| `libx264` | `{ "profile": "lowPower", "recording": { "codec": "libx264", "bitrateKbps": 800, "keyframeInterval": 112 } }` | The `lowPower` preset is `ultrafast` |

For a Raspberry Pi, start with:

```json
{
  "enableHksv": true,
  "media": {
    "profile": "lowPower"
  }
}
```

## Troubleshooting

For support and debugging:

- This repository issues: <https://github.com/zmanuel1234/homebridge-ring-secure-video/issues>

- Upstream Ring wiki (token/auth/camera references): <https://github.com/dgreif/ring/wiki>

### Motion arrives late or doorbell presses are missed

If motion arrives 20–30 seconds late with "Detected Motion from Ring event history fallback" in the
log (or "Ring event history shows motion no push notification reported"), and doorbell presses don't
reach HomeKit at all, Ring's instant push notifications aren't reaching the plugin. Once they do, the
"...from Ring event history fallback" lines stop, and (with the motion history fallback on, the
default) the log says "Ring push notifications are arriving".

1. Check that the Homebridge machine can reach Google's push service: `mtalk.google.com` must
   resolve to a real address (not `0.0.0.0`; DNS ad blockers such as AdGuard or Pi-hole can block it)
   and TCP port 5228 must be open. See the upstream
   [notification troubleshooting](https://github.com/dgreif/ring/wiki/Notification-Troubleshooting).
2. If the connection is fine, Ring may have stopped sending to the plugin's device identity, even
   though the Ring app on your phone still gets alerts. Removing the plugin from Authorized Client
   Devices and signing in again keeps the same identity (it is stored in `.ring.json`), so it may not
   help. What does: turn on **Force Ring API Session Refresh** in the plugin's settings once, and
   restart. The log then shows "Forcing Ring API session refresh" (and usually "Session hardware_id
   not found" as Ring meets the new identity), and the setting turns itself off once the new sign-in
   is saved. Then, in
   the Ring app's Control Center, remove the older `homebridge-ring-secure-video` entry from
   Authorized Client Devices.

With **Automatic Ring Session Refresh** on (the default) and the motion history fallback on, the
plugin does step 2 by itself when Ring's event history shows 3 motion events over at least 30
minutes that Ring sent no push notification for, and no push arrived in between. Events while
motion is snoozed, and events Ring saw no person in (which Smart Alerts may keep quiet), are not
counted. The log then says "Ring event history shows motion that Ring sent no push notification
for", and as a child bridge it restarts (Homebridge then logs that the child bridge process
ended and starts it again at once, which is expected; on the main bridge, the refresh waits for
the next Homebridge restart, and is dropped if a push arrives first). It does this at most once a day, and
stops after 2 refreshes that brought no motion push notification, logging "Ring still sends no
push notifications after 2 automatic Ring session refreshes": then check step 1 and Authorized
Client Devices. If you have Ring send no motion alerts on purpose (for example in some Modes, or on
a schedule), turn the setting off, or the plugin will take the missing alerts for a fault.

Use the "Force Ring ..." settings only for this, and only once. Each API session refresh, automatic
or not, adds an entry to Authorized Client Devices, and many entries can themselves make Ring stop
sending notifications, so after one remove the older `homebridge-ring-secure-video` entry (after
an automatic refresh the log says "Automatic Ring session refresh done", and the optional
`sessionRefreshSensor` opens in the Home app). It also
changes the identity that other Ring plugins in the same Homebridge (such as homebridge-ring) will
use the next time they sign in from scratch, since they share `.ring.json`.

### The Home app shows the Ring accessories as "No Response"

As a child bridge on Linux (where `/proc` is available, as on a Raspberry Pi), the plugin counts the
HomeKit connections to its bridge every minute, so the log tells whether the home hub was still
connected to it. Only the bridge's own port is counted (the alarm, sensors and other accessories
are on it): each camera has a HomeKit port of its own, which the home hub connects to separately.

- At startup: "HomeKit connections to this bridge (port 46486): 1 (192.168.1.23)", with the address of
  each home hub, phone or Mac connected to it, and the cameras' ports, which aren't counted.
- "HomeKit connection from 192.168.1.23 to this bridge (port 46486) closed after 9 h 12 min": a
  connection that had been open 30 minutes or more closed. Such a connection is taken to be a home
  hub's; until one has been seen, connections coming and going (a phone's Home app opening and
  closing) are logged at debug level only.
- "No HomeKit connection to this bridge (port 46486) for 10 min": after a home hub's connection was
  seen, the bridge has had none for 10 minutes. The Home app then usually shows its accessories as
  "No Response" until the hub connects again; restarting this bridge (or the home hub) brings it
  back. Without a home hub, having no connection is normal, and this isn't logged (unless a device
  kept the Home app open for 30 minutes or more).
- "HomeKit connection from 192.168.1.23 to this bridge (port 46486) opened ... (none for 1 h 1 min)":
  connected again.

If the accessories show "No Response" while the log shows the hub still connected, the hub's
connection is open but not answering: restart the home hub (or this bridge).

With **Restart Bridge Without HomeKit** (`restartBridgeWithoutHomeKitMinutes`) set, the child
bridge restarts by itself after that many minutes without any connection to its own port, and the
log says "restarting this child bridge so that the home hub connects again". It does this only
after a home hub's connection (open 30 minutes or more) has been seen, never during a recording or
live view (it waits for them to end), at most once an hour, and after 2 restarts in a row that
brought no connection it stops ("doesn't restart again until one comes") until a home hub or a
phone's Home app connects. Each child bridge keeps its own count, in
`.ring-secure-video-homekit.json` in the Homebridge storage folder. It can't help when the hub's
connection is still open but not answering, as above.

## Development

The plugin and its tests (`test/*.test.ts`) are written in TypeScript. The tests run against the
sources, except the few that check the built package, which load `dist/`. The plugin is published as
compiled JavaScript (`dist/`), which npm builds on `npm ci`, `npm pack` and `npm publish`.

```
npm ci          # installs and builds
npm test        # runs the tests (run npm run build first after changing src/)
npm run check   # type checking
npm run lint    # oxlint
npm run build   # build only
npm run verify  # everything CI checks, including the settings schema and README examples
npm run watch   # rebuilds and restarts a local Homebridge (test/hbConfig) on every change
```

`npm publish` runs `npm run verify` first.

Releases are published to npm by GitHub Actions (`.github/workflows/publish.yml`, the same in the author's other plugins) when a GitHub release is published. The tag must be `v` followed by the version in `package.json`, and **Set as a pre-release** must be ticked exactly for a version with a `-`; a release without notes gets the CHANGELOG section for the version. The workflow runs `npm run release:check`, adds the package and its `SHA256SUMS` to the release, and publishes that package with npm's trusted publishing: a `-dev-` version to npm's `dev` tag, any other pre-release to `beta`, a stable version to `latest` (and then removes an older `beta`). **Run workflow** with a release's tag publishes a release that already exists. CI (`.github/workflows/ci.yml`, also shared) runs `npm run verify` on Node 24 and `npm run test:matrix` on Node 22, 24 and 26. Releases are automatic: a pull request that changes the package must bump the version and add its CHANGELOG section (the `version` job in CI, `.github/scripts/check-version-bump.sh`; changes only to tests, docs, markdown or `.github` need no bump); when it is merged to `main`, `.github/workflows/auto-release.yml` creates the GitHub release for a new stable or `-beta.N` version and starts `publish.yml`; and after publishing, `publish.yml` checks that npm, the git tag and the release agree (`verify-published.sh`). Any other version name (`-rc`, `-dev-`) is still released by hand.

Each version has a section in `CHANGELOG.md`: `## 1.2.3 - date`, an optional one-line summary, then bullets (no Added/Changed/Fixed headings). A release published without notes takes that section as its notes.

## Disclaimer

- **Unofficial.** This plugin is not affiliated with, endorsed by or supported by Ring LLC, Amazon,
  Apple or the Homebridge project. Ring, HomeKit and other names and logos are trademarks of their
  owners and are used only to describe what the plugin works with.
- **Unsupported Ring API.** It talks to Ring through the same private, undocumented API the Ring app
  uses. Ring can change or block it at any time, and features can stop working without warning.
- **Not a safety device.** Don't rely on it for security, alarm monitoring or emergencies. Motion,
  doorbell presses and recordings can be late or missed (for example while a live view is open, when
  Ring stops sending push notifications, or when the Homebridge host is offline). Use the Ring app
  for anything that matters, and use panic or emergency automations at your own risk.
- **Your Ring sign-in.** The Ring refresh token is stored in Homebridge's `config.json` in plain
  text and gives access to your Ring account. Protect that file and its backups, and remove the
  token from logs or config before sharing them. Each Ring API session refresh (automatic or
  forced) adds an entry under Control Center > Authorized Client Devices in the Ring app; remove
  the older one there. Removing the plugin's current entry signs it out of Ring.
- **Recordings and privacy.** HKSV recordings are processed on your Homebridge host and stored in
  iCloud under Apple's terms. You are responsible for following local laws on recording video and
  audio.
- Provided as is, without warranty. See [LICENSE](LICENSE).

## License

MIT. Copyright Dusty Greif, trinityhades and contributors, and zmanuel1234; see [LICENSE](LICENSE).
