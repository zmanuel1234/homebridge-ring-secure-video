import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { BehaviorSubject, Subject } from 'rxjs'
import * as hapNodejs from '@homebridge/hap-nodejs'
import type { Location, RingIntercom } from 'ring-client-api'
import type { RingRestClient } from 'ring-client-api/rest-client'
import { useLogger } from 'ring-client-api/util'
import { setHap } from '../src/hap.js'
import { Intercom } from '../src/intercom.js'
import {
  RING_COMMAND_TIMEOUT_MS,
  RING_CONNECTION_WAIT_MS,
  RingCommandError,
  sendRestCommand,
  waitForConnection,
} from '../src/ring-command.js'
import { config, fake, platformAccessory, serviceOf } from './helpers.js'

setHap(hapNodejs)
useLogger({ logInfo() {}, logError() {} })

// Commands from HomeKit give up during an internet outage instead of being sent when it ends
// (Homebridge's code review, homebridge/plugins#1367).

interface Sent {
  options: { url: string; allowNoResponse?: boolean; signal?: AbortSignal; json?: unknown }
  answer: (value: unknown) => void
  fail: (e: Error) => void
}

/** A Ring REST client whose requests wait until the test answers them. */
function pendingClient() {
  const sent: Sent[] = []
  const restClient = {
    request: (options: Sent['options']) =>
      new Promise((answer, fail) => {
        sent.push({ options, answer, fail })
      }),
  }
  return { sent, restClient: fake<RingRestClient>(restClient) }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

function noUnhandledRejections(t: TestContext) {
  const unhandled: unknown[] = []
  const onUnhandled = (e: unknown) => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  return unhandled
}

test('a REST command is sent without ring-client-api\'s retries, with a signal that aborts it', async () => {
  const { sent, restClient } = pendingClient()
  const result = sendRestCommand(restClient, { url: 'https://example.test/x', method: 'PUT' }, 'Testing')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].options.allowNoResponse, true, 'no retries while there is no response')
  assert.equal(sent[0].options.signal?.aborted, false)
  sent[0].answer({ ok: true })
  assert.deepEqual(await result, { ok: true })
})

test('a REST command Ring doesn\'t answer gives up after a few seconds and is aborted for good', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const unhandled = noUnhandledRejections(t)
  const { sent, restClient } = pendingClient()
  const result = sendRestCommand(restClient, { url: 'https://example.test/x' }, 'Unlocking Gate')
  t.mock.timers.tick(RING_COMMAND_TIMEOUT_MS - 1)
  await flush()
  assert.equal(sent[0].options.signal?.aborted, false, 'still waiting')
  t.mock.timers.tick(1)
  await assert.rejects(result, (e: unknown) =>
    e instanceof RingCommandError && /Unlocking Gate: Ring didn't answer within 7 s, so it was not sent/.test(e.message))
  // The abort reaches the request: ring-client-api's fetch fails at once if it gets to it later
  assert.equal(sent[0].options.signal?.aborted, true)
  // …and that late failure is expected, not an unhandled rejection
  sent[0].fail(new Error('aborted'))
  await flush()
  assert.deepEqual(unhandled, [])
})

test('a cancelled REST command is aborted at once', async () => {
  const { sent, restClient } = pendingClient()
  const cancel = new AbortController()
  const result = sendRestCommand(restClient, { url: 'https://example.test/x' }, 'Unlocking Gate', cancel.signal)
  cancel.abort()
  await assert.rejects(result, /Unlocking Gate: cancelled/)
  assert.equal(sent[0].options.signal?.aborted, true)
})

test('waiting for Ring\'s connection: none when connected, a few seconds at most otherwise', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const onConnected = new BehaviorSubject(true)
  const location = fake<Location>({ onConnected })
  assert.equal(waitForConnection(location, 'Locking'), undefined, 'connected: nothing to wait for')

  onConnected.next(false)
  const back = waitForConnection(location, 'Locking')
  assert.ok(back)
  onConnected.next(true)
  await back

  onConnected.next(false)
  const never = waitForConnection(location, 'Locking Front Lock')
  t.mock.timers.tick(RING_CONNECTION_WAIT_MS)
  await assert.rejects(never!, /Locking Front Lock: not connected to Ring for 5 s, so it was not sent/)
})

function intercom(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { sent, restClient } = pendingClient()
  const data = { device_id: '1234', kind: 'intercom_handset_audio' }
  const device = {
    id: 1,
    name: 'Front Gate',
    deviceType: 'intercom_handset_audio',
    batteryLevel: null,
    isOffline: false,
    data,
    onData: new BehaviorSubject(data),
    onDing: new Subject<void>(),
    onUnlocked: new Subject(),
    onBatteryLevel: new Subject(),
    requestUpdate() {},
    restClient,
  }
  const hap = new hapNodejs.Accessory(device.name, hapNodejs.uuid.generate(`gate-${Math.random()}`))
  new Intercom(fake<RingIntercom>(device), platformAccessory(hap), config({ disableLogs: true }))
  const lock = serviceOf(hap, hapNodejs.Service.LockMechanism)
  const { LockTargetState: Target, LockCurrentState: Current } = hapNodejs.Characteristic
  return {
    sent,
    target: lock.getCharacteristic(Target),
    current: lock.getCharacteristic(Current),
    Target,
    Current,
  }
}

test('an intercom unlock Ring doesn\'t get within a few seconds is an error in Home, and never opens the door later', async (t) => {
  const { sent, target, current, Target, Current } = intercom(t)
  const unlocking = target.handleSetRequest(Target.UNSECURED)
  await flush()
  assert.equal(sent.length, 1)
  assert.match(sent[0].options.url, /devices\/1\/device_rpc$/)
  assert.deepEqual((sent[0].options.json as { request: { method: string } }).request.method, 'unlock_door')
  t.mock.timers.tick(RING_COMMAND_TIMEOUT_MS)
  await assert.rejects(unlocking, (status: unknown) => status === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
  assert.equal(sent[0].options.signal?.aborted, true, 'the request is aborted, so it is never sent later')
  await flush()
  assert.equal(current.value, Current.SECURED, 'shown locked again')
  assert.equal(target.value, Target.SECURED)
  // The Home app can read the lock again (HAP clears the failed write's status once a value is pushed)
  assert.equal(await target.handleGetRequest(), Target.SECURED)
})

test('a lock from Home cancels an intercom unlock that hasn\'t reached Ring', async (t) => {
  const { sent, target, current, Target, Current } = intercom(t)
  const unlocking = target.handleSetRequest(Target.UNSECURED)
  await flush()
  await target.handleSetRequest(Target.SECURED)
  assert.equal(sent[0].options.signal?.aborted, true, 'cancelled before Ring got it')
  await assert.rejects(unlocking)
  await flush()
  assert.equal(current.value, Current.SECURED)
})

test('an intercom unlock Ring answers in time unlocks, as before', async (t) => {
  const { sent, target, current, Target, Current } = intercom(t)
  const unlocking = target.handleSetRequest(Target.UNSECURED)
  await flush()
  sent[0].answer({ result: { code: 0 } })
  await unlocking
  assert.equal(current.value, Current.UNSECURED)
  t.mock.timers.tick(5000)
  assert.equal(current.value, Current.SECURED, 'locked again after 5 s')
})
