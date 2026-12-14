import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { BehaviorSubject, Subject } from 'rxjs'
import * as hapNodejs from '@homebridge/hap-nodejs'
import type { RingIntercom } from 'ring-client-api'
import { useLogger } from 'ring-client-api/util'
import { setHap } from '../src/hap.js'
import type { RingPlatformConfig } from '../src/config.js'
import { Intercom, RING_CALL_HOLD_MS, RING_SNAPSHOT_WAIT_MS, SAME_PRESS_MS } from '../src/intercom.js'
import { CameraSource } from '../src/camera-source.js'
import { config, fake, internals, platformAccessory } from './helpers.js'

setHap(hapNodejs)
useLogger({ logInfo() {}, logError() {} })

function fakeIntercom(deviceType: string, requests: string[]) {
  const data = { device_id: '1234', kind: deviceType }
  return {
    id: 1,
    name: 'Front Gate',
    deviceType,
    batteryLevel: null,
    isOffline: false,
    data,
    onData: new BehaviorSubject(data),
    onDing: new Subject<void>(),
    onUnlocked: new Subject(),
    onBatteryLevel: new Subject(),
    requestUpdate() {},
    restClient: {
      request: async (options: { url: string }): Promise<unknown> => {
        requests.push(options.url)
        return []
      },
    },
  }
}

const mockTimers = (t: TestContext) => t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

/** Call mockTimers(t) first. */
function setUp(t: TestContext, deviceType: string, settings: Partial<RingPlatformConfig> = {}) {
  const requests: string[] = [],
    device = fakeIntercom(deviceType, requests),
    intercom = new Intercom(
      fake<RingIntercom>(device),
      platformAccessory(new hapNodejs.Accessory(device.name, hapNodejs.uuid.generate(deviceType))),
      config(settings),
    )
  return { device, intercom, requests }
}

test('only Intercom Video polls Ring for dings, every 5 s', async (t) => {
  mockTimers(t)
  const audio = setUp(t, 'intercom_handset_audio')
  t.mock.timers.tick(60_000)
  assert.equal(audio.requests.length, 0, 'audio intercoms get their dings by push')

  const video = setUp(t, 'intercom_handset_video')
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(5_000)
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(video.requests.filter((url) => url.endsWith('/dings/active')).length, 3)
})

/** Replaces Intercom Video's frame capture (a Ring call and FFmpeg): records its calls. */
function mockCapture(t: TestContext, frame: () => Promise<Buffer | undefined> = async () => undefined) {
  const captures: { reason: string; holdCallMs?: number }[] = []
  t.mock.method(CameraSource.prototype, 'captureStreamSnapshot', (reason: string, holdCallMs?: number) => {
    captures.push({ reason, holdCallMs })
    return frame()
  })
  return captures
}

/** Counts Doorbell events HomeKit gets. */
function doorbellEvents(intercom: Intercom) {
  const pressed: number[] = []
  internals<{ getService(type: typeof hapNodejs.Service.Doorbell): hapNodejs.Service }>(intercom)
    .getService(hapNodejs.Service.Doorbell)
    .getCharacteristic(hapNodejs.Characteristic.ProgrammableSwitchEvent)
    .on('change', () => pressed.push(1))
  return pressed
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

test('a slow ding check is not stacked or cancelled by the next one', async (t) => {
  mockCapture(t)
  mockTimers(t)
  const requests: string[] = [],
    device = fakeIntercom('intercom_handset_video', requests)
  const pending: { answer?: (dings: unknown) => void } = {}
  device.restClient.request = (options) => {
    requests.push(options.url)
    return new Promise((resolve) => (pending.answer = resolve))
  }
  const intercom = new Intercom(
    fake<RingIntercom>(device),
    platformAccessory(new hapNodejs.Accessory(device.name, hapNodejs.uuid.generate('slow'))),
    config(),
  )
  const pressed = doorbellEvents(intercom)

  t.mock.timers.tick(5_000)
  t.mock.timers.tick(15_000)
  assert.equal(requests.length, 1, 'no new request while one is running')
  assert.ok(pending.answer)
  pending.answer([{ id: 7, doorbot_id: 1, kind: 'ding' }])
  await flush()
  assert.equal(pressed.length, 1, 'the slow answer still counts')
})

// Ring has no snapshot for Intercom Video (#156): a ring takes a frame from its call

test('a ring takes a frame from the call before HomeKit gets the event; Ring is never asked for a snapshot', async (t) => {
  let deliver: (frame: Buffer) => void = () => {}
  const captures = mockCapture(t, () => new Promise((resolve) => (deliver = resolve)))
  mockTimers(t)
  const { device, intercom, requests } = setUp(t, 'intercom_handset_video')
  const pressed = doorbellEvents(intercom)
  device.onDing.next()
  await flush()
  assert.deepEqual(captures, [{ reason: 'ring', holdCallMs: RING_CALL_HOLD_MS }], 'HKSV on: the call stays for the recording')
  assert.equal(pressed.length, 0, 'waits for the frame')
  deliver(Buffer.alloc(0))
  await flush()
  assert.equal(pressed.length, 1)
  assert.ok(!requests.some((url) => url.includes('snapshot')))
})

test("a frame that doesn't come in time doesn't hold up the ring's event", async (t) => {
  mockCapture(t, () => new Promise(() => {}))
  mockTimers(t)
  const { device, intercom } = setUp(t, 'intercom_handset_video')
  const pressed = doorbellEvents(intercom)
  device.onDing.next()
  await flush()
  t.mock.timers.tick(RING_SNAPSHOT_WAIT_MS - 1)
  await flush()
  assert.equal(pressed.length, 0)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(pressed.length, 1)
})

test('without HKSV the call a ring opens for its frame is not kept open', async (t) => {
  const captures = mockCapture(t)
  mockTimers(t)
  const { device, intercom } = setUp(t, 'intercom_handset_video', { enableHksv: false })
  const pressed = doorbellEvents(intercom)
  device.onDing.next()
  await flush()
  assert.deepEqual(captures, [{ reason: 'ring', holdCallMs: 0 }])
  assert.equal(pressed.length, 1)
})

test('the frame is taken once per ring, for both the doorbell and the button switch', async (t) => {
  const captures = mockCapture(t)
  mockTimers(t)
  const { device } = setUp(t, 'intercom_handset_video')
  device.onDing.next()
  await flush()
  assert.equal(captures.length, 1)
})

test('an audio intercom has no camera and takes no frame', async (t) => {
  const captures = mockCapture(t)
  mockTimers(t)
  const { device, intercom } = setUp(t, 'intercom_handset_audio')
  const pressed = doorbellEvents(intercom)
  device.onDing.next()
  await flush()
  assert.deepEqual(captures, [])
  assert.equal(pressed.length, 1)
})

for (const [deviceType, settings, expected] of [
  ['intercom_handset_audio', {}, true],
  ['intercom_handset_audio', { hideDoorbellSwitch: true }, true],
  ['intercom_handset_video', {}, true],
  ['intercom_handset_video', { hideDoorbellSwitch: true }, false],
] as const) {
  test(`${deviceType}${'hideDoorbellSwitch' in settings ? ' with hideDoorbellSwitch' : ''}: button switch for automations ${expected ? 'shown' : 'hidden'}`, (t) => {
    mockTimers(t)
    const { intercom } = setUp(t, deviceType, settings)
    const hasSwitch = internals<{ accessory: { services: { UUID: string }[] } }>(intercom).accessory.services.some(
      (service) => service.UUID === hapNodejs.Service.StatelessProgrammableSwitch.UUID,
    )
    assert.equal(hasSwitch, expected)
  })
}

// One press can reach the plugin twice: by Ring's push and by the 5 s check of the active
// dings (seen 5 to 6 s apart on a real Intercom Video, #156). It must count once.

/** An Intercom Video whose active dings (for the 5 s check) are `active`; timers and Date mocked. */
function pollingIntercom(t: TestContext) {
  mockCapture(t)
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 })
  const { device, intercom } = setUp(t, 'intercom_handset_video')
  const state = { active: [] as { id: number; doorbot_id: number; kind: string }[] }
  device.restClient.request = async () => state.active
  const pressed = doorbellEvents(intercom)
  const checkRuns = async () => {
    t.mock.timers.tick(5_000)
    await flush()
  }
  return { device, state, pressed, checkRuns }
}

test('a press reported by push, then found by the 5 s check, counts once (#156)', async (t) => {
  const { device, state, pressed, checkRuns } = pollingIntercom(t)
  device.onDing.next()
  await flush()
  state.active = [{ id: 71, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  await checkRuns()
  assert.equal(pressed.length, 1)
})

test('a press found by the check, then reported by a late push, counts once', async (t) => {
  const { device, state, pressed, checkRuns } = pollingIntercom(t)
  state.active = [{ id: 72, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  await checkRuns() // the push comes 5 s later, past the 3 s throttle
  device.onDing.next()
  await flush()
  assert.equal(pressed.length, 1)
})

test('a second press still counts: by push, or as a new ding found later by the check', async (t) => {
  const { device, state, pressed, checkRuns } = pollingIntercom(t)
  device.onDing.next()
  await flush()
  t.mock.timers.tick(4_000)
  device.onDing.next() // a second push is a second press
  await flush()
  assert.equal(pressed.length, 2)

  t.mock.timers.tick(SAME_PRESS_MS)
  await flush()
  state.active = [{ id: 73, doorbot_id: 1, kind: 'ding' }]
  await checkRuns() // a new ding long after the last press, seen by the check alone
  assert.equal(pressed.length, 3)
})

test('with no push at all, each new ding the check finds counts once', async (t) => {
  const { state, pressed, checkRuns } = pollingIntercom(t)
  state.active = [{ id: 74, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  await checkRuns()
  state.active = [{ id: 75, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  assert.equal(pressed.length, 2)
})

test('two dings active at once, listed in either order, are not counted again', async (t) => {
  const { state, pressed, checkRuns } = pollingIntercom(t)
  state.active = [{ id: 81, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  t.mock.timers.tick(SAME_PRESS_MS) // a while later, a new ding while the old one is still listed
  await flush()
  state.active = [
    { id: 81, doorbot_id: 1, kind: 'ding' },
    { id: 82, doorbot_id: 1, kind: 'ding' },
  ]
  await checkRuns()
  assert.equal(pressed.length, 2, 'ding 82 counted on the first check that lists it')
  state.active = [
    { id: 82, doorbot_id: 1, kind: 'ding' },
    { id: 81, doorbot_id: 1, kind: 'ding' },
  ]
  await checkRuns()
  state.active = [
    { id: 81, doorbot_id: 1, kind: 'ding' },
    { id: 82, doorbot_id: 1, kind: 'ding' },
  ]
  await checkRuns()
  assert.equal(pressed.length, 2, 'ding 81, then ding 82; neither again')
})

test("the log says how each press was detected, and when one is the press already counted", async (t) => {
  const lines: string[] = []
  useLogger({
    logInfo: (...m: unknown[]) => lines.push(m.join(' ')),
    logError() {},
  })
  t.after(() => useLogger({ logInfo() {}, logError() {} }))
  const { device, state, checkRuns } = pollingIntercom(t)
  device.onDing.next()
  await flush()
  state.active = [{ id: 91, doorbot_id: 1, kind: 'ding' }]
  await checkRuns()
  assert.ok(lines.includes('Doorbell pressed on Front Gate (push) — sending HomeKit event'), lines.join('\n'))
  assert.ok(lines.includes('Front Gate: check, ding 91 is the press already counted'), lines.join('\n'))
})
