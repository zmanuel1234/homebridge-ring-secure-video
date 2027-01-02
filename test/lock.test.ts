import assert from 'node:assert/strict'
import test from 'node:test'
import * as hapNodejs from '@homebridge/hap-nodejs'
import { setHap } from '../src/hap.js'
import { Lock, LOCK_TARGET_TIMEOUT_MS } from '../src/lock.js'
import type { RingDevice } from 'ring-client-api'
import { BehaviorSubject } from 'rxjs'
import { config, fake, internals, platformAccessory, serviceOf } from './helpers.js'

setHap(hapNodejs)
const { LockTargetState: Target } = hapNodejs.Characteristic

// The lock's state logic, with a fake Ring lock (the HomeKit wiring is BaseDeviceAccessory's).
/** A Lock's state logic and the private state the tests check. */
interface LockInternals {
  device: unknown
  targetState?: number
  targetTimer?: ReturnType<typeof setTimeout>
  getTargetState(data: { locked?: string }): number
  setTargetState(state: number): Promise<void>
}

function fakeLock(locked: string | undefined) {
  const commands: string[] = []
  const lock = internals<LockInternals>(Object.create(Lock.prototype))
  // Object.create skips the class fields the constructor would set
  internals<{ targetRequestId: number }>(lock).targetRequestId = 0
  lock.device = {
    data: { locked },
    location: { onConnected: new BehaviorSubject(true) },
    sendCommand: async (command: string) => {
      commands.push(command)
    },
  }
  return { lock, commands }
}

test('the target follows a locked or unlocked lock', () => {
  assert.equal(fakeLock('locked').lock.getTargetState({ locked: 'locked' }), Target.SECURED)
  assert.equal(fakeLock('unlocked').lock.getTargetState({ locked: 'unlocked' }), Target.UNSECURED)
})

test('a jammed or unknown lock reports a valid target (locked), not its current state', () => {
  // LockTargetState only allows UNSECURED (0) and SECURED (1); JAMMED (2) and UNKNOWN (3) are
  // current states only, and HAP rejects them as a target
  for (const locked of ['jammed', 'something-new', undefined]) {
    const target = fakeLock(locked).lock.getTargetState({ locked })
    assert.equal(target, Target.SECURED, String(locked))
  }
})

test('unlocking from HomeKit keeps the unlocked target until Ring reports it', async () => {
  const { lock, commands } = fakeLock('locked')
  await lock.setTargetState(Target.UNSECURED)
  assert.deepEqual(commands, ['lock.unlock'])
  // still locked at Ring: the target is the requested unlock (0), not the locked state
  assert.equal(lock.getTargetState({ locked: 'locked' }), Target.UNSECURED)
})

test('locking from HomeKit sends lock.lock and keeps the locked target', async () => {
  const { lock, commands } = fakeLock('unlocked')
  await lock.setTargetState(Target.SECURED)
  assert.deepEqual(commands, ['lock.lock'])
  assert.equal(lock.getTargetState({ locked: 'unlocked' }), Target.SECURED)
})

test('asking for the state the lock is already in sets no pending target', async () => {
  const { lock, commands } = fakeLock('locked')
  await lock.setTargetState(Target.SECURED)
  assert.deepEqual(commands, ['lock.lock'])
  assert.equal(lock.targetState, undefined)
})

// A whole Lock accessory on a real HAP accessory, fed by Ring's data stream.
async function lockAccessory(initial: string, sendFails?: () => boolean) {
  const { BehaviorSubject } = await import('rxjs')
  const onData = new BehaviorSubject({ locked: initial })
  const connected = new BehaviorSubject(true)
  const commands: string[] = []
  const device = {
    id: 'lock-1',
    zid: 'lock-1',
    name: 'Front Lock',
    deviceType: 'lock',
    onData,
    get data() {
      return onData.value
    },
    location: { onConnected: connected },
    sendCommand: async (command: string) => {
      commands.push(command)
      if (sendFails?.()) throw new Error('Ring hub connection lost')
    },
  }
  const hap = new hapNodejs.Accessory('Front Lock', hapNodejs.uuid.generate(`lock-${Math.random()}`))
  const accessory = platformAccessory(hap, 'Front Lock')
  const lock = new Lock(fake<RingDevice>(device), accessory, config({ disableLogs: true }))
  const service = serviceOf(hap, hapNodejs.Service.LockMechanism)
  const read = async () => ({
    current: await service.getCharacteristic(hapNodejs.Characteristic.LockCurrentState).handleGetRequest(),
    target: await service.getCharacteristic(Target).handleGetRequest(),
  })
  return { onData, read, service, commands, lock, connected }
}

test('a lock that jams and is then unlocked by hand shows unlocked, not "Locking…"', async () => {
  const { onData, read } = await lockAccessory('locked')
  assert.deepEqual(await read(), { current: 1, target: 1 })
  onData.next({ locked: 'jammed' })
  assert.deepEqual(await read(), { current: 2, target: 1 }, 'jammed: target is a valid value')
  onData.next({ locked: 'unlocked' })
  assert.deepEqual(await read(), { current: 0, target: 0 }, 'unlocked by hand')
})

test('an unlock from HomeKit is pending until Ring reports it, then settles', async () => {
  const { onData, read, service, commands } = await lockAccessory('locked')
  await service.getCharacteristic(Target).handleSetRequest(Target.UNSECURED)
  assert.deepEqual(commands, ['lock.unlock'])
  assert.deepEqual(await read(), { current: 1, target: 0 }, 'unlocking…')
  onData.next({ locked: 'unlocked' })
  assert.deepEqual(await read(), { current: 0, target: 0 })
})

test('a lock command Ring never reports gives up after 30 s and shows the lock again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { read, service, commands } = await lockAccessory('locked')
  const target = service.getCharacteristic(Target)
  await target.handleSetRequest(Target.UNSECURED)
  assert.deepEqual(commands, ['lock.unlock'])
  assert.deepEqual(await read(), { current: 1, target: 0 }, 'unlocking…')

  // Ring reports nothing: the command was lost
  t.mock.timers.tick(LOCK_TARGET_TIMEOUT_MS)
  assert.deepEqual(await read(), { current: 1, target: 1 }, 'locked, as Ring last reported')
  assert.equal(target.value, 1, 'HomeKit is told')
})

test('a lock command Ring reports in time leaves no timeout behind', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { onData, read, service, lock } = await lockAccessory('locked')
  await service.getCharacteristic(Target).handleSetRequest(Target.UNSECURED)
  onData.next({ locked: 'unlocked' })
  assert.equal(internals<LockInternals>(lock).targetTimer, undefined)
  t.mock.timers.tick(LOCK_TARGET_TIMEOUT_MS)
  assert.deepEqual(await read(), { current: 0, target: 0 })
})

test('a lock command that cannot be sent shows the lock again at once (dgreif/ring#1938)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let fail = true
  const { read, service, commands } = await lockAccessory('locked', () => fail)
  const target = service.getCharacteristic(Target)
  // the Home app gets an error ("No Response"), not a silent success
  await assert.rejects(target.handleSetRequest(Target.UNSECURED), (status: unknown) =>
    status === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
  assert.deepEqual(commands, ['lock.unlock'])
  // the rejection is logged by the characteristic wiring; let it settle
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(await read(), { current: 1, target: 1 }, 'locked, not "Unlocking…" for 30 s')
  assert.equal(target.value, 1, 'HomeKit is told')

  // a later send that works shows Unlocking… as usual
  fail = false
  await target.handleSetRequest(Target.UNSECURED)
  assert.deepEqual(await read(), { current: 1, target: 0 }, 'unlocking…')
})

test('a failed send of an older lock command leaves a newer pending one alone', async () => {
  const { lock } = fakeLock('locked')
  let rejectFirst: (e: Error) => void = () => {}
  let calls = 0
  internals<{ device: { sendCommand: () => Promise<void> } }>(lock).device.sendCommand = () =>
    ++calls === 1
      ? new Promise<void>((_, reject) => (rejectFirst = reject))
      : Promise.resolve()
  const first = lock.setTargetState(Target.UNSECURED)
  await lock.setTargetState(Target.UNSECURED)
  rejectFirst(new Error('lost'))
  await assert.rejects(first, /lost/)
  assert.equal(lock.getTargetState({ locked: 'locked' }), Target.UNSECURED)
  clearTimeout(lock.targetTimer)
})

test('a failed send of the newest lock command clears its pending target', async () => {
  const { lock } = fakeLock('locked')
  internals<{ device: { sendCommand: () => Promise<void> } }>(lock).device.sendCommand = () =>
    Promise.reject(new Error('lost'))
  await assert.rejects(lock.setTargetState(Target.UNSECURED), /lost/)
  assert.equal(lock.targetState, undefined)
  assert.equal(lock.targetTimer, undefined)
})

// Homebridge's code review (homebridge/plugins#1367): during an internet outage ring-client-api would
// wait for its connection without a limit and send the command, opening the lock, when it returns.
test('a lock command while Ring isn\'t connected gives up after a few seconds and is never sent later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { RING_CONNECTION_WAIT_MS } = await import('../src/ring-command.js')
  const { read, service, commands, connected } = await lockAccessory('locked')
  connected.next(false)
  const target = service.getCharacteristic(Target)
  const unlocking = target.handleSetRequest(Target.UNSECURED)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(commands, [], 'not sent while Ring is unreachable')
  t.mock.timers.tick(RING_CONNECTION_WAIT_MS)
  await assert.rejects(unlocking, (status: unknown) => status === hapNodejs.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(await read(), { current: 1, target: 1 }, 'shown locked, not "Unlocking…"')
  // The internet returns: nothing is sent
  connected.next(true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(commands, [])
})

test('a lock command sent while Ring reconnects goes out once the connection is back, within the wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { commands, connected, lock } = await lockAccessory('locked')
  connected.next(false)
  const unlocking = lock.setTargetState(Target.UNSECURED)
  // a newer request during the wait replaces it: only the newest is sent
  const locking = lock.setTargetState(Target.SECURED)
  connected.next(true)
  await Promise.all([unlocking, locking])
  assert.deepEqual(commands, ['lock.lock'])
})
