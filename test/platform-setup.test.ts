import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReplaySubject, Subject } from 'rxjs'
import * as hapNodejs from '@homebridge/hap-nodejs'
import { RingDevice, RingIntercom, type RingApi, type RingCamera } from 'ring-client-api'
import type { API, Logging, PlatformAccessory as HomebridgeAccessory } from 'homebridge'
import { setHap } from '../src/hap.js'
import {
  CONNECT_GRACE_MS,
  GET_DEVICES_TIMEOUT_MS,
  getRetryDelayMs,
  isPermanentRingError,
  isTransientLocationError,
  PARTIAL_LOCATION_RETRIES,
  RingPlatform,
} from '../src/ring-platform.js'
import { readDeviceList } from '../src/device-list.js'
import { getSessionRefreshSensorUuid } from '../src/session-refresh-sensor.js'
import { config as settings, fake, internals, ringCamera, serviceOf } from './helpers.js'

const ringCameraFor = (id: number) =>
  ringCamera({ id, device_id: `cam${id}`, description: 'Porch', kind: 'stickup_cam_v4', settings: {} }, false)

setHap(hapNodejs)

// What the accessory classes use of Homebridge's PlatformAccessory, backed by a real HAP accessory.
class PlatformAccessory {
  readonly displayName: string
  readonly UUID: string
  readonly category?: number
  readonly context: Record<string, unknown> = {}
  readonly _associatedHAPAccessory: hapNodejs.Accessory
  readonly getService: hapNodejs.Accessory['getService']
  readonly getServiceById: hapNodejs.Accessory['getServiceById']
  readonly addService: hapNodejs.Accessory['addService']
  readonly removeService: hapNodejs.Accessory['removeService']
  constructor(displayName: string, UUID: string, category?: number) {
    this.displayName = displayName
    this.UUID = UUID
    this.category = category
    const hap = new hapNodejs.Accessory(displayName, UUID)
    this._associatedHAPAccessory = hap
    this.getService = hap.getService.bind(hap)
    this.getServiceById = hap.getServiceById.bind(hap)
    this.addService = hap.addService.bind(hap)
    this.removeService = hap.removeService.bind(hap)
  }
  get services() {
    return this._associatedHAPAccessory.services
  }
}

const fakeRingLocation = () => ({
  onDeviceDataUpdate: new Subject(),
  onDevices: new Subject(),
  onConnected: new Subject(),
})

type RingDeviceArgs = ConstructorParameters<typeof RingDevice>

function contactSensor(zid: string, name: string, location: ReturnType<typeof fakeRingLocation>) {
  return new RingDevice(
    fake<RingDeviceArgs[0]>({ zid, name, deviceType: 'sensor.contact', faulted: false, batteryStatus: 'full' }),
    fake<RingDeviceArgs[1]>(location),
    'asset-1',
  )
}

function fakeLocation(name: string, getDevices: () => Promise<unknown[]>) {
  return {
    id: `loc-${name}`,
    name,
    cameras: [],
    chimes: [],
    intercoms: [],
    getDevices,
    supportsLocationModeSwitching: async () => false,
  }
}

function platformWith(
  locations: object[],
  cached: PlatformAccessory[] = [],
  {
    getLocations,
    config: extraConfig = {},
    storagePath = '/nonexistent',
  }: { getLocations?: () => Promise<object[]>; config?: Record<string, unknown>; storagePath?: string } = {},
) {
  const events: Record<string, () => void> = {},
    log = {
      infos: [] as string[],
      info(m: unknown) {
        this.infos.push(String(m))
      },
      debug() {},
      warnings: [] as string[],
      warn(m: unknown) {
        this.warnings.push(String(m))
      },
      errors: [] as string[],
      error(m: unknown) {
        this.errors.push(String(m))
      },
    },
    calls = {
      registered: [] as PlatformAccessory[],
      unregistered: [] as PlatformAccessory[],
      published: [] as PlatformAccessory[],
      disconnects: 0,
      created: 0,
      options: undefined as Record<string, unknown> | undefined,
    },
    api = fake<API>({
      on: (event: string, handler: () => void) => (events[event] = handler),
      platformAccessory: PlatformAccessory,
      registerPlatformAccessories: (_p: string, _n: string, accessories: PlatformAccessory[]) => calls.registered.push(...accessories),
      unregisterPlatformAccessories: (_p: string, _n: string, accessories: PlatformAccessory[]) => calls.unregistered.push(...accessories),
      publishExternalAccessories: (_p: string, accessories: PlatformAccessory[]) => calls.published.push(...accessories),
      user: { configPath: () => '/nonexistent/config.json', storagePath: () => storagePath },
    })

  class TestPlatform extends RingPlatform {
    protected override createRingApi(options: ConstructorParameters<typeof RingApi>[0]) {
      calls.created++
      calls.options = options as unknown as Record<string, unknown>
      return fake<RingApi>({
        onRefreshTokenUpdated: new Subject(),
        getLocations: getLocations ?? (async () => locations),
        disconnect: () => calls.disconnects++,
      })
    }
  }

  const platform = new TestPlatform(
    fake<Logging>(log),
    fake<ConstructorParameters<typeof RingPlatform>[1]>({
      platform: 'Ring Secure Video',
      refreshToken: 'token',
      disableLogs: true,
      ...extraConfig,
    }),
    api,
  )
  for (const accessory of cached) platform.configureAccessory(fake<HomebridgeAccessory>(accessory))
  return { platform, log, calls, events }
}

test('a device that fails to set up does not stop the others', async () => {
  const location = fakeRingLocation(),
    good = contactSensor('good', 'Front Door Sensor', location),
    broken = { id: 'broken', name: 'Broken Sensor', deviceType: 'sensor.contact', data: {} }
  const { platform, log, calls } = platformWith([
    fakeLocation('Home', async () => [broken, good]),
  ])

  await platform.connectToApi()

  assert.deepEqual(calls.registered.map((a) => a.displayName), ['Front Door Sensor'])
  assert.ok(log.errors.some((e) => e.startsWith('Could not set up Broken Sensor (sensor.contact)')))
})

test("a device that fails keeps its HomeKit accessory instead of it being removed", async () => {
  const location = fakeRingLocation(),
    broken = { id: 'broken', name: 'Broken Sensor', deviceType: 'sensor.contact', data: {} },
    uuid = hapNodejs.uuid.generate('broken'),
    cachedBroken = new PlatformAccessory('Broken Sensor', uuid),
    cachedGone = new PlatformAccessory('Removed Sensor', hapNodejs.uuid.generate('gone'))
  const { platform, calls } = platformWith(
    [fakeLocation('Home', async () => [broken, contactSensor('good', 'Door', location)])],
    [cachedBroken, cachedGone],
  )

  await platform.connectToApi()

  assert.deepEqual(calls.unregistered.map((a) => a.displayName), ['Removed Sensor'])
})

test('a location that fails to load for good keeps all cached accessories and does not stop other locations', async () => {
  const location = fakeRingLocation(),
    cached = new PlatformAccessory('Garage Sensor', hapNodejs.uuid.generate('garage'))
  const { platform, log, calls } = platformWith(
    [
      fakeLocation('Cabin', async () => {
        throw new Error('No assets (alarm hubs or beam bridges) found for location Cabin')
      }),
      fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
    ],
    [cached],
  )

  await platform.connectToApi()

  assert.deepEqual(calls.registered.map((a) => a.displayName), ['Front Door Sensor'])
  assert.deepEqual(calls.unregistered, [], 'nothing is removed as stale')
  assert.ok(log.errors.some((e) => e.includes('location "Cabin": No assets')))
})

test('a location whose connection failed once is not asked again (Ring would never answer)', async () => {
  const location = fakeRingLocation()
  let calls = 0
  const { platform, log, calls: platformCalls } = platformWith([
    // Like ring-client-api: rejects once, then waits forever for a connection that failed.
    fakeLocation('Cabin', () => (++calls === 1 ? Promise.reject(new Error('ticket 503')) : new Promise(() => {}))),
    fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
  ])

  await platform.connectToApi()

  assert.deepEqual(platformCalls.registered.map((a) => a.displayName), ['Front Door Sensor'])
  assert.ok(log.errors.some((e) => e.includes('location "Cabin": ticket 503')))
  assert.equal(calls, 1)
})

test("a location Ring never sends devices for is retried with a new connection, as homebridge-ring retries", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation()
  let cabinCalls = 0
  const { platform, log, calls } = platformWith([
    fakeLocation('Cabin', () =>
      ++cabinCalls === 1 ? new Promise(() => {}) : Promise.resolve([contactSensor('cabin', 'Cabin Door', location)]),
    ),
    fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
  ])

  const connecting = platform.connectWithRetry()
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(GET_DEVICES_TIMEOUT_MS)
  await connecting
  // a copy: deepEqual would narrow the list itself to an empty one for the rest of the test
  assert.deepEqual([...calls.registered], [], 'nothing set up yet')
  assert.ok(
    log.errors.some((e) => e.includes('location "Cabin" could not be loaded: Ring sent no devices for location "Cabin" within 60 s')),
  )
  assert.equal(calls.disconnects, 1)

  t.mock.timers.tick(30_000)
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.created, 2)
  assert.deepEqual(calls.registered.map((a) => a.displayName).sort(), ['Cabin Door', 'Front Door Sensor'])
})

test('a location with a Ring server error is retried; one that fails for good is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation()
  const serverError = Object.assign(new Error(''), { response: { status: 503 } })
  const flaky = platformWith([
    fakeLocation('Cabin', () => Promise.reject(serverError)),
    fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
  ])
  await flaky.platform.connectWithRetry()
  assert.deepEqual([...flaky.calls.registered], [])
  assert.match(String(flaky.log.errors.at(-1)), /location "Cabin" could not be loaded: Ring returned HTTP 503\)\. Trying again in 30 s/)
  flaky.events.shutdown()

  const noHub = platformWith([
    fakeLocation('Cabin', () => Promise.reject(new Error('No assets (alarm hubs or beam bridges) found for location Cabin'))),
    fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
  ])
  await noHub.platform.connectWithRetry()
  assert.deepEqual(noHub.calls.registered.map((a) => a.displayName), ['Front Door Sensor'], 'the others are set up at once')
  assert.equal(noHub.calls.created, 1)
})

test('a location that keeps failing with a server error stops holding up the others after 3 retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation()
  const serverError = Object.assign(new Error(''), { response: { status: 503 } })
  const { platform, log, calls } = platformWith([
    fakeLocation('Cabin', () => Promise.reject(serverError)),
    fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
  ])
  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  await platform.connectWithRetry()
  for (const delay of [30_000, 60_000, 120_000]) {
    assert.deepEqual([...calls.registered], [])
    t.mock.timers.tick(delay)
    await flush()
  }
  assert.equal(calls.created, 1 + PARTIAL_LOCATION_RETRIES)
  assert.deepEqual(calls.registered.map((a) => a.displayName), ['Front Door Sensor'], 'set up after 3.5 min')
  assert.ok(log.errors.some((e) => e.includes('location "Cabin": Ring returned HTTP 503. Restart Homebridge to try again')))
})

test('transient location errors: Ring 408, 429, 5xx (also as a cause), or no devices in time', () => {
  for (const status of [408, 429, 500, 503]) {
    assert.equal(isTransientLocationError(Object.assign(new Error(''), { response: { status } })), true, String(status))
  }
  assert.equal(isTransientLocationError(new Error('x', { cause: { response: { status: 502 } } })), true)
  for (const status of [400, 401, 404]) {
    assert.equal(isTransientLocationError(Object.assign(new Error(''), { response: { status } })), false, String(status))
  }
  assert.equal(isTransientLocationError(new Error('No assets found')), false)
  assert.equal(isTransientLocationError(undefined), false)
})

test('when Ring sends no devices for any location, connecting is retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { platform, log, calls } = platformWith([fakeLocation('Home', () => new Promise(() => {}))])

  const connecting = platform.connectWithRetry()
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(GET_DEVICES_TIMEOUT_MS)
  await connecting

  assert.match(String(log.errors.at(-1)), /within 60 s\). Trying again in 30 s/)
  assert.equal(calls.disconnects, 1, 'with a new connection')
})

test('connecting is retried when Ring cannot be reached, with a fresh connection each time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let failures = 2
  const { platform, log, calls } = platformWith([], [], {
    getLocations: async () => {
      if (failures-- > 0) throw new Error('Ring returned 503')
      return []
    },
  })

  await platform.connectWithRetry()
  assert.equal(calls.created, 1)
  assert.match(String(log.errors.at(-1)), /Ring returned 503\). Trying again in 30 s/)

  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.created, 2)
  assert.match(String(log.errors.at(-1)), /Trying again in 60 s/)

  t.mock.timers.tick(60_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.created, 3, 'connected on the third attempt')
  assert.equal(calls.disconnects, 2, 'each failed connection is closed')
})

test('a sign-in Ring rejects during an outage is retried; shutting down stops retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // ring-client-api before 15 reported a Ring sign-in server outage as "Refresh token is not valid".
  let failures = 1
  const outage = platformWith([], [], {
    getLocations: async () => {
      if (failures-- > 0) {
        throw new Error('Refresh token is not valid.  Unable to authenticate with Ring servers.')
      }
      return []
    },
  })
  await outage.platform.connectWithRetry()
  assert.match(String(outage.log.errors.at(-1)), /Trying again in 30 s\. If this keeps happening, sign in again/)
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(outage.calls.created, 2)

  const down = platformWith([], [], {
    getLocations: async () => {
      throw new Error('Ring returned 503')
    },
  })
  await down.platform.connectWithRetry()
  down.events.shutdown()
  t.mock.timers.tick(600_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(down.calls.created, 1)
})

test('a token renewal Ring fails during an outage is retried, without asking to sign in again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // ring-client-api 15's error for a token renewal that failed other than with invalid_grant
  let failures = 1
  const outage = platformWith([], [], {
    getLocations: async () => {
      if (failures-- > 0) {
        throw new Error(
          'Failed to refresh Ring access token (HTTP 503). The existing refresh token has been kept.',
        )
      }
      return []
    },
  })
  await outage.platform.connectWithRetry()
  const logged = String(outage.log.errors.at(-1))
  assert.match(logged, /HTTP 503\)\. The existing refresh token has been kept\.\)\. Trying again in 30 s\.$/)
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(outage.calls.created, 2)
})

test('a retry signs in with the newest token and does not force a new registration again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tokens: (string | undefined)[] = [],
    events: Record<string, () => void> = {},
    log = fake<Logging>({ info() {}, warn() {}, debug() {}, error() {} }),
    api = fake<API>({
      on: (event: string, handler: () => void) => (events[event] = handler),
      platformAccessory: PlatformAccessory,
      registerPlatformAccessories() {},
      unregisterPlatformAccessories() {},
      publishExternalAccessories() {},
      user: { configPath: () => '/nonexistent/config.json', storagePath: () => '/nonexistent' },
    })
  let attempt = 0
  class TestPlatform extends RingPlatform {
    protected override createRingApi(options: ConstructorParameters<typeof RingApi>[0]) {
      tokens.push(options.refreshToken)
      const onRefreshTokenUpdated = new Subject<{ oldRefreshToken?: string; newRefreshToken: string }>()
      return fake<RingApi>({
        onRefreshTokenUpdated,
        disconnect() {},
        getLocations: async () => {
          // Signing in works and replaces the token; loading the locations fails once.
          onRefreshTokenUpdated.next({ oldRefreshToken: options.refreshToken, newRefreshToken: `T${++attempt}` })
          if (attempt === 1) throw Object.assign(new Error(), { response: { status: 500 } })
          return []
        },
      })
    }
  }
  const config: Record<string, unknown> = { platform: 'Ring Secure Video', refreshToken: 'T0', disableLogs: true }
  const platform = new TestPlatform(log, fake<ConstructorParameters<typeof RingPlatform>[1]>(config), api)

  await platform.connectWithRetry()
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(tokens, ['T0', 'T1'])
  assert.equal(config.refreshToken, 'T2')
})

test("when no location's devices can be loaded, connecting is retried", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let failures = 1
  const location = fakeRingLocation()
  const { platform, calls } = platformWith([], [], {
    getLocations: async () => [
      fakeLocation('Home', async () => {
        if (failures-- > 0) throw Object.assign(new Error(), { response: { status: 502 } })
        return [contactSensor('good', 'Front Door Sensor', location)]
      }),
    ],
  })

  await platform.connectWithRetry()
  assert.equal(calls.registered.length, 0)
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.created, 2)
  assert.deepEqual(calls.registered.map((a) => a.displayName), ['Front Door Sensor'])
})

test("while Ring can't be reached at start-up, cached accessories show No Response", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation(),
    cached = new PlatformAccessory('Door', hapNodejs.uuid.generate('good'))
  cached.addService(hapNodejs.Service.ContactSensor)
  let failures = 1
  const { platform } = platformWith(
    [],
    [cached],
    {
      getLocations: async () => {
        if (failures-- > 0) throw new Error('Ring returned 503')
        return [fakeLocation('Home', async () => [contactSensor('good', 'Door', location)])]
      },
    },
  )
  const state = () =>
    serviceOf(cached._associatedHAPAccessory, hapNodejs.Service.ContactSensor)
      .getCharacteristic(hapNodejs.Characteristic.ContactSensorState)
      .handleGetRequest()

  await platform.connectWithRetry()
  await assert.rejects(state, (e) => e === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE)

  t.mock.timers.tick(30_000)
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await state(), hapNodejs.Characteristic.ContactSensorState.CONTACT_DETECTED, "Ring's state once connected")
})

// A cached contact sensor for the device contactSensor('good', ...) sets up.
function cachedDoor() {
  const cached = new PlatformAccessory('Door', hapNodejs.uuid.generate('good'))
  cached.addService(hapNodejs.Service.ContactSensor)
  const state = () =>
    serviceOf(cached._associatedHAPAccessory, hapNodejs.Service.ContactSensor)
      .getCharacteristic(hapNodejs.Characteristic.ContactSensorState)
      .handleGetRequest()
  return { cached, state }
}
const noResponse = (e: unknown) => e === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE

test('with no answer from Ring at all (no network), cached accessories show No Response after 30 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation(),
    { cached, state } = cachedDoor()
  // ring-client-api retries a request that gets no answer by itself, without an error
  const pending: { answer?: (locations: object[]) => void } = {}
  const { platform, log } = platformWith([], [cached], {
    getLocations: () => new Promise((resolve) => (pending.answer = resolve)),
  })

  const connecting = platform.connectWithRetry()
  t.mock.timers.tick(CONNECT_GRACE_MS - 1)
  assert.equal(await state(), hapNodejs.Characteristic.ContactSensorState.CONTACT_DETECTED, 'not yet')
  t.mock.timers.tick(1)
  await assert.rejects(state, noResponse)
  assert.deepEqual(log.warnings, [
    'The Home app shows the Ring accessories as "No Response" until Ring can be reached.',
  ])

  assert.ok(pending.answer)
  pending.answer([fakeLocation('Home', async () => [contactSensor('good', 'Door', location)])])
  await connecting
  assert.equal(await state(), hapNodejs.Characteristic.ContactSensorState.CONTACT_DETECTED)
})

test('an accessory whose value did not change answers again once Ring is reached', async (t) => {
  // The Session Refreshed sensor only sends a value that changed: a read that failed while
  // Ring couldn't be reached must not leave it showing No Response.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation(),
    cached = new PlatformAccessory(
      'Ring Session Refreshed',
      getSessionRefreshSensorUuid('ring-secure-video'),
    )
  cached.addService(hapNodejs.Service.ContactSensor)
  const state = () =>
    serviceOf(cached._associatedHAPAccessory, hapNodejs.Service.ContactSensor)
      .getCharacteristic(hapNodejs.Characteristic.ContactSensorState)
      .handleGetRequest()
  const pending: { answer?: (locations: object[]) => void } = {}
  const { platform } = platformWith([], [cached], {
    getLocations: () => new Promise((resolve) => (pending.answer = resolve)),
    config: { automaticSessionRefresh: true, sessionRefreshSensor: true },
  })

  const connecting = platform.connectWithRetry()
  t.mock.timers.tick(CONNECT_GRACE_MS)
  await assert.rejects(state, noResponse)

  // Without sending HomeKit an event for it (a doorbell's would be a press).
  const changes: unknown[] = []
  serviceOf(cached._associatedHAPAccessory, hapNodejs.Service.ContactSensor)
    .getCharacteristic(hapNodejs.Characteristic.ContactSensorState)
    .on(hapNodejs.CharacteristicEventTypes.CHANGE, (change) => changes.push(change))
  assert.ok(pending.answer)
  pending.answer([fakeLocation('Home', async () => [contactSensor('good', 'Door', location)])])
  await connecting
  assert.equal(await state(), hapNodejs.Characteristic.ContactSensorState.CONTACT_DETECTED)
  assert.deepEqual(changes, [])
})

test('a quick connection leaves cached accessories alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = fakeRingLocation(),
    { cached, state } = cachedDoor()
  const { platform, log } = platformWith(
    [fakeLocation('Home', async () => [contactSensor('good', 'Door', location)])],
    [cached],
  )

  await platform.connectWithRetry()
  t.mock.timers.tick(CONNECT_GRACE_MS)
  assert.equal(await state(), hapNodejs.Characteristic.ContactSensorState.CONTACT_DETECTED)
  assert.deepEqual(log.warnings, [])
})

test('with an error a restart must follow, the No Response notice says so', async () => {
  const { cached, state } = cachedDoor()
  const { platform, log } = platformWith([], [cached], {
    getLocations: async () => {
      throw new Error('Your version of Node.js is too old to support this plugin')
    },
  })

  await platform.connectWithRetry()
  await assert.rejects(state, noResponse)
  assert.deepEqual(log.warnings, [
    'The Home app shows the Ring accessories as "No Response" until this is fixed and Homebridge restarts.',
  ])
})

test('a kept accessory that could not be set up shows No Response', async () => {
  const location = fakeRingLocation(),
    broken = { id: 'broken', name: 'Broken Sensor', deviceType: 'sensor.contact', data: {} },
    cached = new PlatformAccessory('Broken Sensor', hapNodejs.uuid.generate('broken'))
  const service = cached.addService(hapNodejs.Service.ContactSensor)
  const { platform } = platformWith(
    [fakeLocation('Home', async () => [broken, contactSensor('good', 'Door', location)])],
    [cached],
  )

  await platform.connectToApi()

  const state = service.getCharacteristic(hapNodejs.Characteristic.ContactSensorState)
  await assert.rejects(
    () => state.handleGetRequest(),
    (e) => e === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
  )
})

test('retry delays, permanent errors and error descriptions', async () => {
  const { describeError } = await import('../src/ring-platform.js')
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(getRetryDelayMs), [
    30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000,
  ])
  assert.equal(isPermanentRingError(new Error('Your current NodeJS version (v18) is too old to support this plugin.')), true)
  assert.equal(isPermanentRingError(new Error('Refresh token is not valid.  Unable to authenticate')), false)
  assert.equal(isPermanentRingError(new Error('Ring returned 503')), false)
  assert.equal(describeError(Object.assign(new Error(), { response: { status: 503 } })), 'Ring returned HTTP 503')
  assert.equal(describeError('plain'), 'plain')
})

test('shutting down disconnects from Ring and shuts down the cameras', async () => {
  const location = fakeRingLocation()
  const { platform, calls, events } = platformWith([
    fakeLocation('Home', async () => [contactSensor('door', 'Door', location)]),
  ])
  await platform.connectToApi()
  const { CameraSource } = await import('../src/camera-source.js')
  const camera = new CameraSource(
    fake<RingCamera>({ name: 'Front Door', id: 'cam', operatingOnBattery: false, data: { settings: {} } }),
    settings(),
  )
  let cameraShutDown = false
  internals<{ mediaIngress: { shutdown(): void } }>(camera).mediaIngress.shutdown = () => (cameraShutDown = true)
  assert.equal(calls.disconnects, 0)
  events.shutdown()
  assert.equal(calls.disconnects, 1)
  assert.equal(cameraShutDown, true, 'cameras are shut down too')
})

test("hideDeviceIds also takes homebridge-ring's id for a Ring Intercom Video", async () => {
  const intercom = new RingIntercom(
    fake<ConstructorParameters<typeof RingIntercom>[0]>({
      id: 7,
      kind: 'intercom_handset_video',
      description: 'Front Gate',
      subscribed: true,
      settings: {},
    }),
    fake<ConstructorParameters<typeof RingIntercom>[1]>({ request: async () => ({}) }),
  )
  const location = { ...fakeLocation('Home', async () => []), intercoms: [intercom] }
  for (const [label, hidden, expectCreated] of [
    ['not hidden', [], 1],
    ["homebridge-ring's id", [hapNodejs.uuid.generate('7')], 0],
    ["this plugin's id", [hapNodejs.uuid.generate('7intercam')], 0],
  ] as const) {
    const { platform } = platformWith([location], [], { config: { hideDeviceIds: hidden } })
    let created = 0
    internals<{ accessoryFactory: () => unknown }>(platform).accessoryFactory = () => () => {
      created++
    }
    await platform.connectWithRetry()
    assert.equal(created, expectCreated, label)
  }
})

test("with externalCameraIdSalt, homebridge-ring's unsalted camera id in hideDeviceIds doesn't hide the camera", async () => {
  // The salt keeps the camera apart from the id homebridge-ring gives it; a hide list may hold
  // that id on purpose (an existing setup with the salt set), so it must not start hiding it.
  const camera = ringCameraFor(9)
  const location = { ...fakeLocation('Home', async () => []), cameras: [camera] }
  for (const [label, hidden, expectCreated] of [
    ['not hidden', [], 1],
    ["homebridge-ring's unsalted id", [hapNodejs.uuid.generate('9camera')], 1],
    ["this plugin's salted id", [hapNodejs.uuid.generate('9camera-salt1')], 0],
  ] as const) {
    const { platform } = platformWith([location], [], {
      config: { hideDeviceIds: hidden, externalCameraIdSalt: 'salt1' },
    })
    let created = 0
    internals<{ accessoryFactory: () => unknown }>(platform).accessoryFactory = () => () => {
      created++
    }
    await platform.connectWithRetry()
    assert.equal(created, expectCreated, label)
  }
  camera.disconnect()
})

test('an invalid hksvLiveViewers or motionClearSeconds is logged once at start; valid ones are not', () => {
  const bad = platformWith([], [], { config: { hksvLiveViewers: 'lots', motionClearSeconds: -5 } })
  assert.deepEqual(bad.log.warnings, [
    'hksvLiveViewers "lots" is not valid; using 1 for cameras with HKSV',
    'motionClearSeconds -5 is not valid; using 30',
  ])
  const good = platformWith([], [], { config: { hksvLiveViewers: 3, motionClearSeconds: 16.1 } })
  assert.deepEqual(good.log.warnings, [])
})

test('motionForward takes the ID the log shows, and the list of devices is saved for the settings page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsv-devices-')),
    location = fakeRingLocation(),
    motion = new RingDevice(
      fake<RingDeviceArgs[0]>({ zid: 'm1', name: 'Hallway Motion Sensor', deviceType: 'sensor.motion', faulted: false }),
      fake<RingDeviceArgs[1]>(location),
      'asset-1',
    ),
    door = contactSensor('c1', 'Front Door Sensor', location),
    motionUuid = hapNodejs.uuid.generate('m1')
  try {
    const { platform, log } = platformWith([fakeLocation('Home', async () => [motion, door])], [], {
      storagePath: dir,
      config: {
        hideDeviceIds: [hapNodejs.uuid.generate('c1')],
        motionForwardSocket: 'other-plugin/motion-input.sock',
        motionForward: [
          { device: motionUuid, input: 'Hallway Ring' },
          { device: 'Nothing Like This', input: 'Nowhere' },
        ],
      },
    })
    await platform.connectToApi()

    assert.ok(log.infos.some((m) => m === 'Forwarding motion from Hallway Motion Sensor to the input "Hallway Ring"'), log.infos.join('\n'))
    assert.ok(log.warnings.some((m) => m.includes('no Ring device is named or numbered "Nothing Like This"')))
    assert.ok(!log.warnings.some((m) => m.includes(motionUuid)), 'the ID matched')

    const list = readDeviceList(dir)
    assert.ok(list)
    assert.deepEqual(
      list.devices.map(({ id, name, kind, hidden, motion: canForward }) => ({ id, name, kind, hidden, canForward })),
      [
        { id: motionUuid, name: 'Hallway Motion Sensor', kind: 'sensor.motion', hidden: false, canForward: true },
        { id: hapNodejs.uuid.generate('c1'), name: 'Front Door Sensor', kind: 'sensor.contact', hidden: true, canForward: false },
      ],
    )
    assert.ok(Date.parse(list.updated) > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('motionForward without a socket passes nothing on and says so once; with one it forwards', async () => {
  const location = fakeRingLocation(),
    motion = () =>
      new RingDevice(
        fake<RingDeviceArgs[0]>({ zid: 'm1', name: 'Hallway Motion Sensor', deviceType: 'sensor.motion', faulted: false }),
        fake<RingDeviceArgs[1]>(location),
        'asset-1',
      ),
    lines = [{ device: 'Hallway Motion Sensor', input: 'Hallway Ring' }],
    noSocket = (m: string) => m.includes('no socket of the other plugin is set')
  for (const socket of [undefined, '', '  ']) {
    const device = motion(),
      { platform, log } = platformWith([fakeLocation('Home', async () => [device])], [], {
        config: { motionForward: lines, ...(socket === undefined ? {} : { motionForwardSocket: socket }) },
      })
    await platform.connectToApi()
    assert.equal(log.warnings.filter(noSocket).length, 1, log.warnings.join('\n'))
    assert.ok(!log.infos.some((m) => m.startsWith('Forwarding motion')))
  }
  // A bad socket value is said as such, once, not as a missing one
  for (const value of [7, [], [' ']]) {
    const bad = platformWith([fakeLocation('Home', async () => [motion()])], [], {
      config: { motionForward: lines, motionForwardSocket: value },
    })
    await bad.platform.connectToApi()
    assert.equal(bad.log.warnings.filter((m) => m.includes('motionForwardSocket is not text')).length, 1)
    assert.ok(!bad.log.warnings.some(noSocket))
  }
  // No lines: nothing is said about the socket, even a bad one
  for (const config of [{}, { motionForwardSocket: 7 }]) {
    const none = platformWith([fakeLocation('Home', async () => [motion()])], [], { config })
    await none.platform.connectToApi()
    assert.ok(!none.log.warnings.some((m) => m.includes('ocket')), none.log.warnings.join('\n'))
  }
  const set = platformWith([fakeLocation('Home', async () => [motion()])], [], {
    config: { motionForward: lines, motionForwardSocket: '/run/other/m.sock' },
  })
  await set.platform.connectToApi()
  assert.ok(set.log.infos.includes('Forwarding motion from Hallway Motion Sensor to the input "Hallway Ring"'))
  assert.ok(!set.log.warnings.some(noSocket))
})

test('when a location failed to load the list is still saved, marked as partial, and the others are set up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsv-devices-')),
    location = fakeRingLocation()
  try {
    const { platform, calls } = platformWith(
      [
        fakeLocation('Cabin', async () => {
          throw new Error('No assets (alarm hubs or beam bridges) found for location Cabin')
        }),
        fakeLocation('Home', async () => [contactSensor('good', 'Front Door Sensor', location)]),
      ],
      [],
      { storagePath: dir },
    )
    await platform.connectToApi()
    assert.deepEqual(calls.registered.map((a) => a.displayName), ['Front Door Sensor'])
    const list = readDeviceList(dir)
    assert.equal(list?.partial, true)
    assert.deepEqual(list?.devices.map((d) => d.name), ['Front Door Sensor'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the device list marks devices hidden by onlyDeviceTypes, and a complete list is not partial', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsv-devices-')),
    location = fakeRingLocation()
  try {
    const { platform } = platformWith(
      [fakeLocation('Home', async () => [contactSensor('c1', 'Front Door Sensor', location)])],
      [],
      { storagePath: dir, config: { onlyDeviceTypes: ['sensor.motion'] } },
    )
    await platform.connectToApi()
    const list = readDeviceList(dir)
    assert.equal(list?.partial, false)
    assert.deepEqual(list?.devices.map((d) => [d.name, d.hidden]), [['Front Door Sensor', true]])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Homebridge's code review (homebridge/plugins#1367)
function modeLocation(supports: () => Promise<boolean>) {
  return {
    ...fakeLocation('Home', async () => []),
    supportsLocationModeSwitching: supports,
    onLocationMode: new ReplaySubject<string>(1),
    getLocationMode: async () => ({ mode: 'home' }),
  }
}
const cachedMode = () => new PlatformAccessory('Home Mode', hapNodejs.uuid.generate('loc-Homemode'))

test('ring-client-api doesn\'t poll the location mode (its polling doesn\'t catch a failed read): the Mode accessory does', async () => {
  const { platform, calls } = platformWith([fakeLocation('Home', async () => [])])
  await platform.connectToApi()
  assert.ok(calls.options && 'locationModePollingSeconds' in calls.options)
  assert.equal(calls.options.locationModePollingSeconds, undefined)
})

test('a failed check for location modes keeps the Mode accessory; only Ring saying there are none removes it', async () => {
  const failing = platformWith([modeLocation(async () => {
    throw new Error('Request failed with status 500')
  })], [cachedMode()])
  await failing.platform.connectToApi()
  assert.deepEqual(failing.calls.unregistered, [], 'kept, with its room and automations')

  const none = platformWith([modeLocation(async () => false)], [cachedMode()])
  await none.platform.connectToApi()
  assert.deepEqual(none.calls.unregistered.map((a) => a.displayName), ['Home Mode'], 'Ring says no modes: removed')

  const fresh = platformWith([modeLocation(async () => {
    throw new Error('Request failed with status 500')
  })])
  await fresh.platform.connectToApi()
  assert.deepEqual(fresh.calls.registered, [], 'not added without an answer either')
})

test('a check for location modes with no answer in time counts as no clear answer: setup goes on, the Mode accessory stays', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { LOCATION_MODES_CHECK_TIMEOUT_MS } = await import('../src/ring-platform.js')
  const { platform, calls } = platformWith([modeLocation(() => new Promise(() => {}))], [cachedMode()])
  const connecting = platform.connectToApi()
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(LOCATION_MODES_CHECK_TIMEOUT_MS)
  await connecting
  assert.deepEqual(calls.unregistered, [], 'kept')
})
