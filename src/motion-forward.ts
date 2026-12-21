import { connect } from 'net'
import { isAbsolute, resolve } from 'path'
import type { Observable, Subscription } from 'rxjs'
import { distinctUntilChanged, map } from 'rxjs/operators'
import { RingCamera, RingDevice, RingDeviceType } from 'ring-client-api'

/**
 * Passes a Ring motion sensor's (or camera's) motion on to another Homebridge plugin, as a line
 * on a local socket that the other plugin listens on. The socket is set in the settings
 * (motionForwardSocket); there is no default, so nothing is sent until it is set.
 *
 * The protocol, for any plugin that wants to listen: each time a device's motion starts, the
 * plugin connects, writes one line `{"input":"<name>"}` (JSON, ending in a newline), and reads
 * one line back: `ok`, `unknown input`, `not ready`, `busy` or `bad request`. Anything else, no
 * answer within two seconds, or no socket, counts as nothing listening. When a motion sensor's
 * motion ends it sends `{"cleared":"<name>"}` the same way, and says nothing about the answer: a
 * listener that doesn't know it answers `bad request`, after which no more ends are sent to that
 * input until the plugin restarts. Cameras send no end (Ring only tells of their motion).
 *
 * Best effort and silent: Ring's own accessories never depend on it, and a plugin that isn't
 * installed or isn't running (no socket) is not an error. What is sent is only that the input
 * saw motion, never anything about the Ring account.
 */

const MAX_SOCKET_LENGTH = 300

/**
 * The socket from the settings: an absolute path, or one relative to Homebridge's storage folder
 * (a Windows named pipe, \\.\pipe\..., is taken as it is). Empty or unset is undefined (off);
 * a value that can't be a path is said to `warn` and is off too.
 */
export function resolveMotionSocket(
  value: unknown,
  storagePath: string,
  warn: (message: string) => void = () => {},
): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    warn('motionForwardSocket is not text; motion is not passed on.')
    return undefined
  }
  const text = value.trim()
  if (!text) return undefined
  // oxlint-disable-next-line no-control-regex
  if (text.length > MAX_SOCKET_LENGTH || /[\u0000-\u001f]/.test(text)) {
    warn(`motionForwardSocket must be a path of up to ${MAX_SOCKET_LENGTH} characters, on one line; motion is not passed on.`)
    return undefined
  }
  if (text.startsWith('\\\\.\\pipe\\') || text.startsWith('\\\\?\\pipe\\')) return text
  return isAbsolute(text) ? text : resolve(storagePath, text)
}

export interface MotionForwardEntry {
  /** A Ring device's name, or its ID (the ID in the log). */
  device: string
  /** The name of the input in the other plugin. */
  input: string
}

const MAX_ENTRIES = 64
const MAX_NAME_LENGTH = 100
const SEND_TIMEOUT_MS = 2000
// Motion a sensor repeats within this is one visit: a chatty sensor must not flood the socket
const MIN_GAP_MS = 1000

/**
 * The settings' list, as far as it is usable: entries with a device and an input, trimmed.
 * Anything else (a hand-edited value the form wouldn't allow) is left out, with the reason
 * handed to `warn`.
 */
export function parseMotionForward(
  value: unknown,
  warn: (message: string) => void = () => {},
): MotionForwardEntry[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    warn('motionForward is not a list; it is ignored.')
    return []
  }
  const entries: MotionForwardEntry[] = []
  value.forEach((item: unknown, i) => {
    if (typeof item !== 'object' || item === null) {
      warn(`motionForward line ${i + 1} is not a device and an input name; it is ignored.`)
      return
    }
    const raw = item as Record<string, unknown>,
      device = typeof raw.device === 'string' ? raw.device.trim() : '',
      input = typeof raw.input === 'string' ? raw.input.trim() : ''
    if (!device && !input) return // an empty row in the form
    if (!device || !input || device.length > MAX_NAME_LENGTH || input.length > MAX_NAME_LENGTH) {
      warn(`motionForward line ${i + 1} needs both a device and an input name (up to ${MAX_NAME_LENGTH} characters); it is ignored.`)
      return
    }
    if (entries.length >= MAX_ENTRIES) {
      warn(`motionForward holds at most ${MAX_ENTRIES} lines; the rest are ignored.`)
      return
    }
    entries.push({ device, input })
  })
  return entries
}

export type SendResult = 'ok' | 'unknown input' | 'not ready' | 'busy' | 'bad request' | 'unreachable'

/**
 * Sends one input name to the socket and returns the answer. Never throws and never waits for
 * more than SEND_TIMEOUT_MS: no socket, a refused connection, a slow or odd answer are all
 * 'unreachable'.
 */
export function sendMotionInput(socketPath: string, input: string, cleared = false): Promise<SendResult> {
  return new Promise((resolve) => {
    let answer = '',
      done = false
    const finish = (result: SendResult) => {
        if (done) return
        done = true
        clearTimeout(timer)
        socket.destroy()
        resolve(result)
      },
      socket = connect(socketPath),
      timer = setTimeout(() => finish('unreachable'), SEND_TIMEOUT_MS)
    // Neither holds Homebridge's shutdown back for the few seconds it may take
    timer.unref()
    socket.unref()
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(`${JSON.stringify(cleared ? { cleared: input } : { input })}\n`))
    socket.on('data', (chunk: string) => {
      answer += chunk
      const end = answer.indexOf('\n')
      if (end < 0) {
        if (answer.length > 100) finish('unreachable')
        return
      }
      const line = answer.slice(0, end).trim()
      finish(
        line === 'ok' ||
          line === 'unknown input' ||
          line === 'not ready' ||
          line === 'busy' ||
          line === 'bad request'
          ? line
          : 'unreachable',
      )
    })
    socket.on('error', () => finish('unreachable'))
    socket.on('close', () => finish('unreachable'))
  })
}

/** A device the forwarder can watch: only what it uses, so tests can stand in for Ring's. */
export interface WatchedDevice {
  device: unknown
  /** The ID the log shows for the accessory (the one hideDeviceIds takes). */
  id: string
  name: string
}

/** Whether a Ring device reports motion: a motion sensor, or a camera or doorbell. */
export function isMotionSource(device: unknown) {
  if (device instanceof RingCamera) return true
  if (!(device instanceof RingDevice)) return false
  const type = device.deviceType as string
  return (
    type === (RingDeviceType.MotionSensor as string) ||
    type === (RingDeviceType.BeamsMotionSensor as string) ||
    (type === (RingDeviceType.Sensor as string) && device.name.toLowerCase().includes('motion'))
  )
}

/** A device's motion, on and off, as Ring reports it (the forwarder picks out starts and ends). */
function motionStarts(device: unknown): Observable<boolean> | undefined {
  if (device instanceof RingCamera) return device.onMotionDetected
  if (device instanceof RingDevice) {
    return device.onData.pipe(map((data) => data.faulted === true))
  }
  return undefined
}

export class MotionForwarder {
  private readonly subscriptions: Subscription[] = []
  private readonly matched = new Set<number>()
  private readonly lastSent = new Map<string, number>()
  private readonly warned = new Set<string>()
  /** Inputs whose listener didn't understand an end of motion: none are sent to them any more. */
  private readonly noEnds = new Set<string>()
  /** Per input, the sensors feeding it that are in motion: its end is sent only when the last of them clears. */
  private readonly inMotion = new Map<string, Set<object>>()
  private stopped = false

  constructor(
    private readonly entries: MotionForwardEntry[],
    private readonly socketPath: string,
    private readonly log: {
      info(message: string): void
      warn(message: string): void
      debug(message: string): void
    },
    private readonly send: typeof sendMotionInput = sendMotionInput,
  ) {}

  get active() {
    return this.entries.length > 0
  }

  /** Starts watching the devices of one location that a line of the settings names. */
  attach(devices: WatchedDevice[]) {
    if (this.stopped) return
    for (const { device, id, name } of devices) {
      try {
        this.attachDevice(device, id, name)
      } catch (e) {
        // A bonus feature never stops Ring's own accessories from being set up
        this.log.warn(`Motion forwarding: could not watch ${name}: ${describe(e)}`)
      }
    }
  }

  private attachDevice(device: unknown, id: string, name: string) {
    const lines = this.entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => matches(entry.device, device, id, name))
    if (!lines.length) return
    // Matched even if it can't be watched, so the warning about a missing device stays true
    lines.forEach(({ index }) => this.matched.add(index))
    const events = isMotionSource(device) ? motionStarts(device) : undefined
    if (!events) {
      this.log.warn(`Motion forwarding: ${name} is not a motion sensor or camera, so it is not forwarded.`)
      return
    }
    // Only a motion sensor has a real end; a camera's "no motion" is a timeout of Ring's alert
    const ends = !(device instanceof RingCamera)
    for (const { entry } of lines) {
      this.log.info(`Forwarding motion from ${name} to the input "${entry.input}"`)
      // The first value is how it is now, which is not motion that just started (or ended)
      let last: boolean | undefined
      const me = {},
        busy = this.inMotion.get(entry.input) ?? new Set<object>()
      this.inMotion.set(entry.input, busy)
      this.subscriptions.push(
        events.pipe(distinctUntilChanged()).subscribe((on) => {
          const rising = on && last === false,
            falling = !on && last === true
          last = on
          if (on) busy.add(me)
          else busy.delete(me)
          if (rising) void this.forward(entry.input)
          else if (falling && ends && busy.size === 0) void this.forwardEnd(entry.input)
        }),
      )
    }
  }

  /** After every location is set up: lines that matched no device are said, once. */
  reportUnmatched() {
    try {
      this.entries.forEach((entry, index) => {
        if (!this.matched.has(index)) {
          this.log.warn(
            `Motion forwarding: no Ring device is named or numbered "${entry.device}" (for the input "${entry.input}"). Use the name shown in Ring, or the ID from the log.`,
          )
        }
      })
    } catch {
      // only a log that failed
    }
  }

  stop() {
    this.stopped = true
    this.subscriptions.splice(0).forEach((s) => s.unsubscribe())
  }

  private async forward(input: string) {
    // Per input, not per device: two sensors feeding one input within a second are one message
    const now = Date.now(),
      before = this.lastSent.get(input)
    if (before !== undefined && now - before < MIN_GAP_MS) return
    this.lastSent.set(input, now)
    let result: SendResult
    try {
      result = await this.send(this.socketPath, input)
    } catch {
      result = 'unreachable'
    }
    if (this.stopped) return
    try {
      if (result === 'ok') {
        this.log.debug(`Motion forwarded to the input "${input}"`)
        // So that a later outage is said again
        for (const key of [...this.warned]) if (key.startsWith(`${input}\n`)) this.warned.delete(key)
      } else if (result === 'busy') {
        this.log.debug(`The other plugin was busy; motion for the input "${input}" was not forwarded`)
      } else if (!this.warned.has(`${input}\n${result}`)) {
        // Once per kind of answer: a plugin that isn't there would otherwise be said on every motion
        this.warned.add(`${input}\n${result}`)
        const why =
          result === 'unknown input'
            ? 'the other plugin has no input of that name (check the name, and restart its child bridge after adding it)'
            : result === 'not ready'
              ? 'the other plugin is not ready yet'
              : result === 'bad request'
                ? 'the other plugin did not understand the message (update both plugins)'
                : `nothing is listening on ${this.socketPath} (is the other plugin installed and running, with its motion inputs on?)`
        this.log.warn(`Motion could not be forwarded to the input "${input}": ${why}. This is said once until it works.`)
      }
    } catch {
      // only a log that failed
    }
  }

  /** The end of an input's motion: best effort and silent, never a warning (motion's own messages say what is wrong). */
  private async forwardEnd(input: string) {
    if (this.noEnds.has(input)) return
    let result: SendResult
    try {
      result = await this.send(this.socketPath, input, true)
    } catch {
      result = 'unreachable'
    }
    if (this.stopped) return
    try {
      if (result === 'bad request') {
        this.noEnds.add(input)
        this.log.debug(`The other plugin does not take the end of motion; it is not sent to the input "${input}" any more`)
      } else if (result === 'ok') {
        this.log.debug(`End of motion forwarded to the input "${input}"`)
      }
    } catch {
      // only a log that failed
    }
  }
}

function describe(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

function matches(wanted: string, device: unknown, accessoryId: string, name: string) {
  const text = wanted.trim().toLowerCase(),
    { id: ringId, name: ringName } = device as { id?: unknown; name?: unknown }
  return (
    name.trim().toLowerCase() === text ||
    (typeof ringName === 'string' && ringName.trim().toLowerCase() === text) ||
    accessoryId.toLowerCase() === text ||
    ((typeof ringId === 'number' || typeof ringId === 'string') && String(ringId).toLowerCase() === text)
  )
}
