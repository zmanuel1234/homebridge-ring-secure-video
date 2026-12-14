import assert from 'node:assert/strict'
import test from 'node:test'
import * as hapNodejs from '@homebridge/hap-nodejs'
import { setHap } from '../src/hap.js'
import { Camera, getMotionWatchdogMs, MOTION_WATCHDOG_MS } from '../src/camera.js'
import {
  getLiveViewerLimit,
  LIVE_VIEWERS_WITHOUT_HKSV,
  releaseTalkback,
  sendTalkbackPacket,
  takeTalkback,
  TALKBACK_IDLE_MS,
} from '../src/camera-source.js'
import { RtpHeader, RtpPacket } from 'werift'
import type { RingPlatformConfig } from '../src/config.js'
import { config, platformAccessory, pushNotification, ringCamera, useMockFriendlyIntervals } from './helpers.js'

setHap(hapNodejs)

test('hksvLiveViewers: 1 to 10 with HKSV on, 1 otherwise; 10 without HKSV, as homebridge-ring', () => {
  assert.equal(getLiveViewerLimit({}, true), 1)
  for (const viewers of [1, 4, 10]) assert.equal(getLiveViewerLimit({ hksvLiveViewers: viewers }, true), viewers)
  for (const invalid of [0, 11, 2.5, -1, NaN, '3' as unknown as number]) {
    assert.equal(getLiveViewerLimit({ hksvLiveViewers: invalid }, true), 1, String(invalid))
  }
  assert.equal(getLiveViewerLimit({}, false), LIVE_VIEWERS_WITHOUT_HKSV)
  assert.equal(getLiveViewerLimit({ hksvLiveViewers: 3 }, false), 10)
})

test('motionClearSeconds: 10 to 300 s, else 30 s', () => {
  assert.equal(getMotionWatchdogMs({}), MOTION_WATCHDOG_MS)
  assert.equal(MOTION_WATCHDOG_MS, 30_000)
  assert.equal(getMotionWatchdogMs({ motionClearSeconds: 65 }), 65_000)
  assert.equal(getMotionWatchdogMs({ motionClearSeconds: 10 }), 10_000)
  assert.equal(getMotionWatchdogMs({ motionClearSeconds: 300 }), 300_000)
  for (const invalid of [9, 301, NaN, Infinity, '65' as unknown as number]) {
    assert.equal(getMotionWatchdogMs({ motionClearSeconds: invalid }), 30_000, String(invalid))
  }
})

/** A wired Ring doorbell as a Camera accessory on a real HAP accessory. */
function doorbell(t: test.TestContext, settings: Partial<RingPlatformConfig>) {
  useMockFriendlyIntervals(t)
  const device = ringCamera({ id: 1, device_id: 'abc123', description: 'Front Door', kind: 'doorbell_scallop', settings: {} }, true)
  const hap = new hapNodejs.Accessory('Front Door', hapNodejs.uuid.generate(`front-door-${Math.random()}`))
  new Camera(
    device,
    platformAccessory(hap, 'Front Door'),
    config({ platform: 'Ring Secure Video', enableCameraMotionHistory: false, disableLogs: true, ...settings }),
  )
  t.after(() => device.disconnect())
  return { device, hap }
}

const streams = (hap: hapNodejs.Accessory) =>
  hap.services.filter((service) => service.UUID === hapNodejs.Service.CameraRTPStreamManagement.UUID).length

for (const [label, settings, expected] of [
  ['HKSV on by default: 1', {}, 1],
  ['hksvLiveViewers 3: 3', { hksvLiveViewers: 3 }, 3],
  ['without HKSV: 10, as homebridge-ring', { enableHksv: false }, 10],
] as const) {
  test(`a camera offers HomeKit its live streams: ${label}`, (t) => {
    assert.equal(streams(doorbell(t, settings).hap), expected)
  })
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

const push = (category: string, id: number) =>
  pushNotification({
    android_config: { category: `com.ring.pn.live-event.${category}` },
    data: { event: { ding: { id, detection_type: category } }, device: { id: 1 } },
  })

for (const [label, settings, category] of [
  ['motion, history fallback off', { enableCameraMotionHistory: false }, 'motion'],
  ['motion, history fallback on (the default)', { enableCameraMotionHistory: true }, 'motion'],
  ['a doorbell press with doorbellPressMotion', { doorbellPressMotion: true }, 'ding'],
] as const) {
  test(`motionClearSeconds sets how long motion stays on: ${label}`, async (t) => {
    const { device, hap } = doorbell(t, { motionClearSeconds: 65, ...settings })
    const motion = () =>
      hap.getService(hapNodejs.Service.MotionSensor)?.getCharacteristic(hapNodejs.Characteristic.MotionDetected).value
    device.processPushNotification(push(category, 71))
    await settle()
    assert.equal(motion(), true)
    t.mock.timers.tick(30_000)
    await settle()
    assert.equal(motion(), true, 'still on at 30 s')
    t.mock.timers.tick(35_000)
    await settle()
    assert.equal(motion(), false, 'off at 65 s')
  })
}

test('talk-back into a shared Ring call: one viewer at a time', () => {
  const call = {},
    first = {},
    second = {}
  assert.equal(takeTalkback(call, first, 0), true)
  assert.equal(takeTalkback(call, second, 100), false, 'the other viewer is talking')
  assert.equal(takeTalkback(call, first, 200), true)
  assert.equal(takeTalkback(call, second, 200 + TALKBACK_IDLE_MS), true, 'the first went quiet')
  assert.equal(takeTalkback(call, first, 300 + TALKBACK_IDLE_MS), false)
  releaseTalkback(call, first) // not the talker: no effect
  assert.equal(takeTalkback(call, first, 400 + TALKBACK_IDLE_MS), false)
  releaseTalkback(call, second) // its live view stopped
  assert.equal(takeTalkback(call, first, 500 + TALKBACK_IDLE_MS), true)
  assert.equal(takeTalkback({}, second, 0), true, 'another call is separate')
})

test("two viewers' talk-back into one Ring call: only the first viewer's packets reach Ring", () => {
  const sent: string[] = []
  let speakerActivations = 0
  const call = {
      activateCameraSpeaker: () => speakerActivations++,
      sendAudioPacket: (packet: RtpPacket) => sent.push(packet.payload.toString()),
    },
    first = {},
    second = {},
    packet = (text: string) =>
      new RtpPacket(new RtpHeader({ payloadType: 111, sequenceNumber: 1, timestamp: 1, ssrc: 5 }), Buffer.from(text)).serialize()
  sendTalkbackPacket(call, first, { speakerActive: false }, packet('first'))
  sendTalkbackPacket(call, second, { speakerActive: false }, packet('second'))
  assert.deepEqual(sent, ['first'])
  assert.equal(speakerActivations, 1)
  releaseTalkback(call, first)
})
