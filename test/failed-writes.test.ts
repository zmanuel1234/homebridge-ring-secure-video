import assert from 'node:assert/strict'
import test from 'node:test'
import { BehaviorSubject } from 'rxjs'
import * as hapNodejs from '@homebridge/hap-nodejs'
import { setHap } from '../src/hap.js'
import type { RingDevice } from 'ring-client-api'
import { Switch } from '../src/switch.js'
import { Camera } from '../src/camera.js'
import { config, platformAccessory, fake, ringCamera, serviceOf, useMockFriendlyIntervals } from './helpers.js'

setHap(hapNodejs)

// A write that Ring (or the Ring hub) fails shows Ring's last reported value again at once,
// instead of the request for up to 10 s (as homebridge-ring 15, dgreif/ring#1938).

const { Characteristic, Service } = hapNodejs

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** A Ring switch on a real HAP accessory; setInfo is Ring's command. */
function ringSwitch(setInfo: () => Promise<void>) {
  const data = { name: 'Porch Light', zid: 'zid-switch', on: false },
    onData = new BehaviorSubject(data),
    device = {
      name: 'Porch Light',
      zid: 'zid-switch',
      get data() {
        return onData.value
      },
      onData,
      setInfo,
    },
    hap = new hapNodejs.Accessory('Porch Light', hapNodejs.uuid.generate(`switch-${Math.random()}`))
  new Switch(fake<RingDevice>(device), platformAccessory(hap, 'Porch Light'), config({ disableLogs: true }))
  return serviceOf(hap, Service.Switch).getCharacteristic(Characteristic.On)
}

test('a switch command that fails shows the switch as Ring reports it at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const on = ringSwitch(() => Promise.reject(new Error('Ring hub connection lost')))
  await on.handleSetRequest(true)
  await settle()
  assert.equal(on.value, false, 'off, as Ring last reported, without waiting 10 s')
  assert.equal(await on.handleGetRequest(), false)
})

test("a failed command doesn't undo a newer one sent meanwhile", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let failFirst: (e: Error) => void = () => {},
    calls = 0
  const on = ringSwitch(() =>
    ++calls === 1 ? new Promise<void>((_, reject) => (failFirst = reject)) : Promise.resolve(),
  )
  await on.handleSetRequest(true)
  await on.handleSetRequest(false)
  await on.handleSetRequest(true)
  failFirst(new Error('lost'))
  await settle()
  assert.equal(on.value, true, 'the newest request stays shown')
})

test('a command that works is still shown while Ring acts on it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const on = ringSwitch(() => Promise.resolve())
  await on.handleSetRequest(true)
  await settle()
  assert.equal(on.value, true)
})

/** A camera with a light and an in-home doorbell switch whose Ring commands fail. */
function failingCamera(t: test.TestContext) {
  useMockFriendlyIntervals(t)
  const device = ringCamera(
    {
      id: 1,
      device_id: 'abc123',
      description: 'Front Door',
      kind: 'doorbell_scallop',
      led_status: 'off',
      settings: { chime_settings: { type: 0, enable: false } },
    },
    true,
  )
  const fail = () => Promise.reject(new Error('Ring returned 500'))
  device.setLight = fail
  device.setInHomeDoorbell = fail
  const hap = new hapNodejs.Accessory('Front Door', hapNodejs.uuid.generate(`front-door-${Math.random()}`))
  new Camera(
    device,
    platformAccessory(hap, 'Front Door'),
    config({ platform: 'Ring Secure Video', enableCameraMotionHistory: false, disableLogs: true }),
  )
  t.after(() => device.disconnect())
  const switchOn = (subType: string) =>
    hap.services
      .find((service) => service.UUID === Service.Switch.UUID && service.subtype === subType)
      ?.getCharacteristic(Characteristic.On)
  return {
    light: serviceOf(hap, Service.Lightbulb).getCharacteristic(Characteristic.On),
    inHomeDoorbell: switchOn('In-Home Doorbell'),
  }
}

test("a camera light Ring fails to turn on shows off at once, not for its 30 s target", async (t) => {
  const { light } = failingCamera(t)
  await light.handleSetRequest(true)
  await settle()
  assert.equal(light.value, false)
  assert.equal(await light.handleGetRequest(), false)
})

test('an in-home doorbell switch Ring fails to change shows its state again at once', async (t) => {
  const { inHomeDoorbell } = failingCamera(t)
  assert.ok(inHomeDoorbell, 'the camera has the switch')
  await settle()
  assert.equal(inHomeDoorbell.value, false)
  await inHomeDoorbell.handleSetRequest(true)
  await settle()
  assert.equal(inHomeDoorbell.value, false)
})
