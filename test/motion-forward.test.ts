// Passing a Ring sensor's motion on to another plugin's motion inputs: the settings, the line
// sent over the socket, and when a device's motion is sent.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RingCamera, RingDevice, type AnyCameraData, type PushNotification } from 'ring-client-api'
import { Subject } from 'rxjs'
import {
  MotionForwarder,
  parseMotionForward,
  resolveMotionSocket,
  sendMotionInput,
  type SendResult,
} from '../src/motion-forward.js'
import { fake } from './helpers.js'

test('the socket: no default, absolute or in the storage folder, odd values said and off', () => {
  const said: string[] = [],
    warn = (message: string) => said.push(message),
    storage = '/var/lib/homebridge'
  assert.equal(resolveMotionSocket(undefined, storage, warn), undefined)
  assert.equal(resolveMotionSocket(null, storage, warn), undefined)
  assert.equal(resolveMotionSocket('   ', storage, warn), undefined)
  assert.deepEqual(said, [])
  assert.equal(resolveMotionSocket(' /run/other/m.sock ', storage, warn), '/run/other/m.sock')
  assert.equal(resolveMotionSocket('other-plugin/motion-input.sock', storage, warn), join(storage, 'other-plugin', 'motion-input.sock'))
  assert.equal(resolveMotionSocket('\\\\.\\pipe\\other', storage, warn), '\\\\.\\pipe\\other')
  assert.deepEqual(said, [])
  assert.equal(resolveMotionSocket(42, storage, warn), undefined)
  assert.match(said.at(-1)!, /not text/)
  assert.equal(resolveMotionSocket('a\nb', storage, warn), undefined)
  assert.match(said.at(-1)!, /one line/)
  assert.equal(resolveMotionSocket('x'.repeat(301), storage, warn), undefined)
  assert.equal(said.length, 3)
})

test('the settings list: trimmed, empty rows skipped, bad lines said and left out', () => {
  const said: string[] = [],
    warn = (message: string) => said.push(message)
  assert.deepEqual(parseMotionForward(undefined, warn), [])
  assert.deepEqual(parseMotionForward([], warn), [])
  assert.deepEqual(said, [])
  assert.deepEqual(
    parseMotionForward(
      [
        { device: '  Hallway Motion ', input: ' Hallway Ring ' },
        {}, // an empty row of the form
        { device: 'Garage' }, // no input
        { input: 'Porch' }, // no device
        { device: 'x'.repeat(101), input: 'Long' },
        'not an object',
        { device: 'Porch', input: 'Porch Ring' },
      ],
      warn,
    ),
    [
      { device: 'Hallway Motion', input: 'Hallway Ring' },
      { device: 'Porch', input: 'Porch Ring' },
    ],
  )
  assert.equal(said.length, 4)
  assert.match(said[0], /line 3 needs both a device and an input/)
  assert.deepEqual(parseMotionForward('nope', warn), [])
  assert.match(said.at(-1)!, /not a list/)
  const many = Array.from({ length: 70 }, (_, i) => ({ device: `d${i}`, input: `i${i}` }))
  assert.equal(parseMotionForward(many, warn).length, 64)
})

// A stand-in for the other plugin's socket: `answer` gets each line, and returns what to say
async function withSocket(
  answer: ((line: string) => string | undefined) | 'silent',
  run: (path: string, lines: string[]) => Promise<void>,
) {
  const folder = mkdtempSync(join(tmpdir(), 'rsv-forward-')),
    path = join(folder, 'm.sock'),
    lines: string[] = [],
    sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end < 0) return
      const line = buffer.slice(0, end)
      lines.push(line)
      if (answer === 'silent') return
      const reply = answer(line)
      if (reply !== undefined) socket.write(reply + '\n')
    })
    socket.on('error', () => undefined)
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  try {
    await run(path, lines)
  } finally {
    sockets.forEach((s) => s.destroy())
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(folder, { recursive: true, force: true })
  }
}

test('sending an end of motion: one JSON line with "cleared"', async () => {
  await withSocket(
    () => 'ok',
    async (path, lines) => {
      assert.equal(await sendMotionInput(path, 'Known', true), 'ok')
      assert.deepEqual(lines, ['{"cleared":"Known"}'])
    },
  )
})

test('sending an input name: one JSON line out, the answer back', async () => {
  await withSocket(
    (line) => ((JSON.parse(line) as { input: string }).input === 'Known' ? 'ok' : 'unknown input'),
    async (path, lines) => {
      assert.equal(await sendMotionInput(path, 'Known'), 'ok')
      assert.equal(await sendMotionInput(path, 'Other'), 'unknown input')
      assert.deepEqual(lines, ['{"input":"Known"}', '{"input":"Other"}'])
    },
  )
  await withSocket(() => 'not ready', async (path) => {
    assert.equal(await sendMotionInput(path, 'X'), 'not ready')
  })
})

test('busy and bad request answers are told apart from "not listening"', async () => {
  await withSocket(() => 'busy', async (path) => assert.equal(await sendMotionInput(path, 'X'), 'busy'))
  await withSocket(() => 'bad request', async (path) => assert.equal(await sendMotionInput(path, 'X'), 'bad request'))
})

test('a name with quotes or a newline is sent as one safe line', async () => {
  await withSocket(() => 'ok', async (path, lines) => {
    await sendMotionInput(path, 'a "b"\nc')
    assert.equal(lines.length, 1)
    assert.equal((JSON.parse(lines[0]) as { input: string }).input, 'a "b"\nc')
  })
})

test('no socket, a strange answer, or no answer at all is "unreachable", never an error', async () => {
  assert.equal(await sendMotionInput(join(tmpdir(), 'rsv-no-such-socket'), 'X'), 'unreachable')
  await withSocket(() => 'something else', async (path) => {
    assert.equal(await sendMotionInput(path, 'X'), 'unreachable')
  })
  await withSocket('silent', async (path) => {
    assert.equal(await sendMotionInput(path, 'X'), 'unreachable')
  })
})

// ---- the forwarder, on Ring's own classes with stand-in data

const fakeLocation = () => ({ onDeviceDataUpdate: new Subject(), onDevices: new Subject(), onConnected: new Subject() })

function sensor(zid: string, name: string, deviceType: string, faulted = false) {
  const location = fakeLocation()
  const device = new RingDevice(
    fake<ConstructorParameters<typeof RingDevice>[0]>({ zid, name, deviceType, faulted }),
    fake<ConstructorParameters<typeof RingDevice>[1]>(location),
    'asset-1',
  )
  return { device, set: (value: boolean) => location.onDeviceDataUpdate.next({ zid, faulted: value }) }
}

function camera() {
  const restClient = { onSession: new Subject(), request: async () => ({}) }
  return new RingCamera(
    fake<AnyCameraData>({ id: 7, description: 'Front Door', kind: 'doorbell_scallop', settings: {} }),
    true,
    fake<ConstructorParameters<typeof RingCamera>[2]>(restClient),
    false,
  )
}

const motionPush = (id: number): PushNotification =>
  fake<PushNotification>({
    android_config: { category: 'com.ring.pn.live-event.motion' },
    data: { event: { ding: { id, detection_type: 'motion' } }, device: { id: 7 } },
  })

function forwarder(entries: { device: string; input: string }[]) {
  const sent: string[] = [],
    said: string[] = [],
    results: SendResult[] = [],
    log = {
      info: (m: string) => said.push(`info: ${m}`),
      warn: (m: string) => said.push(`warn: ${m}`),
      debug: () => undefined,
    },
    ends: string[] = [],
    endResults: SendResult[] = [],
    f = new MotionForwarder(entries, '/nowhere/m.sock', log, async (_path, input, cleared) => {
      if (cleared) {
        ends.push(input)
        return endResults.shift() ?? 'ok'
      }
      sent.push(input)
      return results.shift() ?? 'ok'
    })
  return { f, sent, said, results, ends, endResults }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test('a motion sensor: only the moment motion starts is sent, and not what was on at start', async () => {
  const { device, set } = sensor('z1', 'Hallway Motion', 'sensor.motion'),
    { f, sent } = forwarder([{ device: 'hallway motion', input: 'Hallway Ring' }])
  f.attach([{ device, id: 'z1', name: 'Hallway Motion' }])
  await tick()
  assert.deepEqual(sent, []) // starting up sends nothing
  set(false)
  await tick()
  assert.deepEqual(sent, [])
  set(true)
  await tick()
  assert.deepEqual(sent, ['Hallway Ring'])
  set(true) // the same state again
  set(false)
  await tick()
  assert.deepEqual(sent, ['Hallway Ring']) // motion ending is not motion
  f.stop()
})

test('a motion sensor: the end of its motion is sent as an end, not at start, and not for a camera', async () => {
  const { device, set } = sensor('z11', 'Stairs Motion', 'sensor.motion', true),
    { f, sent, ends } = forwarder([{ device: 'Stairs Motion', input: 'Stairs' }])
  f.attach([{ device, id: 'z11', name: 'Stairs Motion' }])
  await tick()
  assert.deepEqual(ends, [], 'already on at start: no end sent for it yet, and nothing at start')
  set(false) // it was on at start: its end is real, so it is sent
  await tick()
  assert.deepEqual(ends, ['Stairs'])
  set(true)
  set(false)
  await tick()
  assert.deepEqual([sent, ends], [['Stairs'], ['Stairs', 'Stairs']])
  f.stop()
  const cam = camera(),
    c = forwarder([{ device: 'Front Door', input: 'Door Ring' }])
  c.f.attach([{ device: cam, id: '7camera', name: 'Front Door' }])
  cam.processPushNotification(motionPush(2))
  await tick()
  assert.deepEqual(c.sent, ['Door Ring'])
  assert.deepEqual(c.ends, [], 'a camera sends no end')
  c.f.stop()
  cam.disconnect?.()
})

test('two sensors feeding one input: its end is sent only when both have cleared', async () => {
  const a = sensor('z13', 'Stairs A', 'sensor.motion'),
    b = sensor('z14', 'Stairs B', 'sensor.motion'),
    { f, ends } = forwarder([{ device: 'Stairs A', input: 'Stairs' }, { device: 'Stairs B', input: 'Stairs' }])
  f.attach([{ device: a.device, id: 'z13', name: 'Stairs A' }, { device: b.device, id: 'z14', name: 'Stairs B' }])
  a.set(false)
  b.set(false)
  a.set(true)
  b.set(true)
  a.set(false)
  await tick()
  assert.deepEqual(ends, [], 'B is still in motion')
  b.set(false)
  await tick()
  assert.deepEqual(ends, ['Stairs'])
  f.stop()
})

test('an end that the other plugin does not understand stops ends to that input, silently; a missing plugin says nothing for an end', async () => {
  const { device, set } = sensor('z12', 'Hall', 'sensor.motion'),
    { f, said, ends, endResults } = forwarder([{ device: 'Hall', input: 'Hall In' }])
  f.attach([{ device, id: 'z12', name: 'Hall' }])
  set(false)
  endResults.push('unreachable', 'bad request')
  for (let i = 0; i < 3; i++) {
    set(true)
    set(false)
    await tick()
    await tick()
  }
  assert.deepEqual(ends, ['Hall In', 'Hall In'], 'after "bad request", no more ends')
  assert.equal(said.filter((m) => m.startsWith('warn:')).length, 0, 'no warning about ends')
  f.stop()
})

test('a sensor that is already on when the plugin starts does not send until it has been off', async () => {
  const { device, set } = sensor('z2', 'Porch Motion', 'sensor.motion', true),
    { f, sent } = forwarder([{ device: 'Porch Motion', input: 'Porch' }])
  f.attach([{ device, id: 'z2', name: 'Porch Motion' }])
  await tick()
  assert.deepEqual(sent, [])
  set(false)
  set(true)
  await tick()
  assert.deepEqual(sent, ['Porch'])
  f.stop()
})

test('a device is found by its Ring name, its ID or the HomeKit ID in the log, in any case', async () => {
  for (const wanted of ['Hallway Motion', 'HALLWAY MOTION', 'z3', 'abc-123-hk']) {
    const { device, set } = sensor('z3', 'Hallway Motion', 'sensor.motion'),
      { f, sent, said } = forwarder([{ device: wanted, input: 'In' }])
    // the name a HomeKit accessory gets can carry a suffix the setting doesn't know about
    f.attach([{ device, id: 'abc-123-hk', name: 'Hallway Motion (test)' }])
    f.reportUnmatched()
    set(false)
    set(true)
    await tick()
    assert.deepEqual(sent, ['In'], wanted)
    assert.deepEqual(said.filter((m) => m.startsWith('warn')), [], wanted)
    f.stop()
  }
})

test('one device can feed several inputs, and each line is its own', async () => {
  const { device, set } = sensor('z4', 'Hall', 'sensor.motion'),
    { f, sent } = forwarder([
      { device: 'Hall', input: 'A' },
      { device: 'z4', input: 'B' },
      { device: 'Elsewhere', input: 'C' },
    ])
  f.attach([{ device, id: 'z4', name: 'Hall' }])
  set(false)
  set(true)
  await tick()
  assert.deepEqual(sent.sort(), ['A', 'B'])
  f.stop()
})

test('a camera: a new motion alert is sent once', async () => {
  const cam = camera(),
    { f, sent } = forwarder([{ device: 'Front Door', input: 'Door Ring' }])
  f.attach([{ device: cam, id: '7camera', name: 'Front Door' }])
  await tick()
  assert.deepEqual(sent, [])
  cam.processPushNotification(motionPush(1))
  await tick()
  assert.deepEqual(sent, ['Door Ring'])
  f.stop()
  cam.disconnect?.()
})

test('lines that match nothing, or a device that has no motion, are said, once', () => {
  const { device } = sensor('z5', 'Front Door Contact', 'sensor.contact'),
    { f, said } = forwarder([
      { device: 'Front Door Contact', input: 'Contact' },
      { device: 'No Such Device', input: 'Nowhere' },
    ])
  f.attach([{ device, id: 'z5', name: 'Front Door Contact' }])
  f.reportUnmatched()
  assert.equal(said.length, 2)
  assert.match(said[0], /Front Door Contact is not a motion sensor or camera/)
  assert.match(said[1], /no Ring device is named or numbered "No Such Device"/)
  f.stop()
})

test('a repeated start within a second is one message, and a missing plugin is said once', async () => {
  const { device, set } = sensor('z6', 'Hall', 'sensor.motion'),
    { f, sent, said, results } = forwarder([{ device: 'Hall', input: 'Hall In' }])
  f.attach([{ device, id: 'z6', name: 'Hall' }])
  results.push('unreachable', 'unreachable')
  set(false)
  set(true)
  set(false)
  set(true) // within a second of the last
  await tick()
  assert.deepEqual(sent, ['Hall In'])
  assert.equal(said.filter((m) => m.includes('could not be forwarded')).length, 1)
  f.stop()
})

test('after stop, nothing is watched or sent', async () => {
  const { device, set } = sensor('z7', 'Hall', 'sensor.motion'),
    { f, sent } = forwarder([{ device: 'Hall', input: 'In' }])
  f.attach([{ device, id: 'z7', name: 'Hall' }])
  f.stop()
  set(false)
  set(true)
  await tick()
  assert.deepEqual(sent, [])
  // a location set up after the stop is not watched either
  const { device: late, set: setLate } = sensor('z8', 'Hall', 'sensor.motion')
  f.attach([{ device: late, id: 'z8', name: 'Hall' }])
  setLate(false)
  setLate(true)
  await tick()
  assert.deepEqual(sent, [])
})

test('a busy answer is not said; a bad request is; a working plugin makes a later outage said again', async () => {
  const { device, set } = sensor('z9', 'Hall', 'sensor.motion'),
    { f, said, results } = forwarder([{ device: 'Hall', input: 'In' }]),
    wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1100)),
    motion = async () => {
      set(false)
      set(true)
      await tick()
    },
    warnings = () => said.filter((m) => m.startsWith('warn: Motion could not')).length
  f.attach([{ device, id: 'z9', name: 'Hall' }])
  results.push('busy')
  await motion()
  assert.equal(warnings(), 0)
  await wait()
  results.push('bad request')
  await motion()
  assert.equal(warnings(), 1)
  assert.match(said.at(-1)!, /did not understand/)
  await wait()
  results.push('ok')
  await motion()
  await wait()
  results.push('unreachable')
  await motion()
  assert.equal(warnings(), 2)
  f.stop()
})

test('a device that makes watching throw is said and does not stop the others', async () => {
  const bad = new Proxy({}, { get: () => { throw new Error('odd device') } }),
    { device, set } = sensor('z10', 'Hall', 'sensor.motion'),
    { f, sent, said } = forwarder([{ device: 'Hall', input: 'In' }, { device: 'Odd', input: 'Other' }])
  assert.doesNotThrow(() =>
    f.attach([
      { device: bad, id: 'odd', name: 'Odd' },
      { device, id: 'z10', name: 'Hall' },
    ]),
  )
  assert.ok(said.some((m) => m.includes('could not watch Odd: odd device')))
  set(false)
  set(true)
  await tick()
  assert.deepEqual(sent, ['In'])
  f.stop()
})
