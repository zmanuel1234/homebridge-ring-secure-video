import type { AlarmMode, RingApiOptions } from 'ring-client-api'
import { logError, logInfo } from 'ring-client-api/util'
import {
  closeSync,
  fchmodSync,
  fchownSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'fs'
import type { Stats } from 'fs'
import type { API } from 'homebridge'
import { createHash, randomBytes } from 'crypto'
import { basename, dirname, join } from 'path'
import type { MediaConfigInput } from './media-config.js'

const systemIdFileName = '.ring.json'

/**
 * Whether this process is a Homebridge child bridge: Homebridge (1.8 and 2) runs one as a fork of
 * its childBridgeFork.js, and removes `_bridge` from the plugin's config there, so the config can't
 * tell. (The main bridge can be a fork too: hb-service starts it with one.)
 */
export function isChildBridge(script = process.argv[1]) {
  return basename(script ?? '') === 'childBridgeFork.js'
}

export const controlCenterDisplayName = 'homebridge-ring-secure-video'

export interface RingPlatformConfig extends RingApiOptions {
  alarmOnEntryDelay?: boolean
  /** Seconds the alarm mode set from HomeKit must stay unchanged before it is sent to Ring. */
  alarmModeChangeDelaySeconds?: number
  enableHksv?: boolean
  forceRefreshRingPushCredentials?: boolean
  forceRefreshRingApiSession?: boolean
  automaticSessionRefresh?: boolean
  sessionRefreshSensor?: boolean
  /** Minutes without a HomeKit connection after which a child bridge restarts (unset: never). */
  restartBridgeWithoutHomeKitMinutes?: number
  doorbellPressMotion?: boolean
  /** Seconds a camera's motion stays on after its last motion event (10 to 300, 30 by default). */
  motionClearSeconds?: number
  /** Live views of one camera at once with HKSV on (1 to 10, 1 by default). */
  hksvLiveViewers?: number
  enableCameraMotionHistory?: boolean
  disableHksvOnBattery?: boolean
  /**
   * Media configuration: the recording profile, and recording settings that take precedence
   * over the profile's defaults.
   */
  media?: MediaConfigInput
  homeKitAccessoryTag?: string
  beamDurationSeconds?: number
  ffmpegPath?: string
  hideLightGroups?: boolean
  hideDoorbellSwitch?: boolean
  hideCameraLight?: boolean
  hideCameraMotionSensor?: boolean
  cameraMotionNotificationSensor?: boolean
  hideCameraSirenSwitch?: boolean
  hideInHomeDoorbellSwitch?: boolean
  hideAlarmSirenSwitch?: boolean
  externalCameraIdSalt?: string
  hideDeviceIds?: string[]
  /** Ring motion sensors and cameras whose motion is passed on to an input of another plugin. */
  motionForward?: { device?: string; input?: string }[]
  /** The other plugin's socket: an absolute path, or one relative to Homebridge's storage folder. No default. */
  motionForwardSocket?: string
  nightModeBypassFor: AlarmMode
  onlyDeviceTypes?: string[]
  showPanicButtons?: boolean
  disableLogs?: boolean
}

// Errors where a temporary file next to the target can't be created or can't replace it, but
// writing the file in place may still work: a folder you can't write to, a file bind-mounted on
// its own (Docker), a file another program has open on Windows, another file system, an owner or
// group a container can't map (EINVAL from fchown).
const writeInPlaceOn = new Set(['EACCES', 'EPERM', 'EBUSY', 'EXDEV', 'EROFS', 'EINVAL'])

const reportedInPlace = new Set<string>()

function writeInPlace(filePath: string, contents: string, reason: string) {
  // Once per file: a bind-mounted config.json would otherwise log this with every token renewal.
  if (!reportedInPlace.has(filePath)) {
    reportedInPlace.add(filePath)
    logInfo(`Writing ${filePath} in place (${reason})`)
  }
  writeFileSync(filePath, contents)
}

function removeStaleTemporaryFiles(folder: string, name: string) {
  try {
    for (const entry of readdirSync(folder)) {
      if (!entry.startsWith(`.${name}.`) || !entry.endsWith('.tmp')) continue
      const file = join(folder, entry)
      // Older than a minute: left behind by a crash, not another writer's work in progress.
      if (Date.now() - statSync(file).mtimeMs > 60_000) rmSync(file, { force: true })
    }
  } catch {
    // best effort
  }
}

/**
 * Replaces a file's contents so that it is never left half-written: the new contents go to a
 * temporary file next to it, are flushed to disk, and then take the file's place in one step. A
 * power cut or a full disk on a Raspberry Pi would otherwise leave config.json cut short, and
 * Homebridge would not start. A symlinked file is written where its link points, and the file
 * keeps its permissions. Where that can't work (the file belongs to someone else and this isn't
 * root, a folder you can't write to, a bind-mounted file, ...) it is written in place as before.
 */
export function writeFileAtomic(filePath: string, contents: string) {
  let target = filePath,
    previous: Stats | undefined
  try {
    target = realpathSync(filePath)
    previous = statSync(target)
  } catch {
    let dangling = false
    try {
      dangling = lstatSync(filePath).isSymbolicLink()
    } catch {
      // a new file
    }
    if (dangling) {
      return writeInPlace(filePath, contents, 'its link points nowhere yet')
    }
  }

  const uid = process.getuid?.()
  if (previous && uid !== undefined && uid !== 0 && previous.uid !== uid) {
    // A new file would be owned by this user instead of the file's owner.
    return writeInPlace(target, contents, 'it belongs to another user')
  }

  const folder = dirname(target),
    name = basename(target),
    temporary = join(folder, `.${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      // writeSync may write part of it at a time; it throws on an error (e.g. ENOSPC on a full
      // disk). Not writeFileSync(fd): the Homebridge verification check logs a write to a file
      // descriptor as a write to a file named after its number, in the current folder.
      const data = Buffer.from(contents)
      for (let written = 0; written < data.length; ) {
        const count = writeSync(fd, data, written, data.length - written)
        if (!count) throw new Error(`Nothing was written to ${temporary}`)
        written += count
      }
      // Owner and group first: changing them clears setuid/setgid bits set by a chmod.
      if (previous && uid === 0) {
        fchownSync(fd, previous.uid, previous.gid)
      } else if (previous && previous.gid !== process.getgid?.()) {
        // A shared group (e.g. for the Homebridge UI); EPERM writes in place, keeping it.
        fchownSync(fd, -1, previous.gid)
      }
      fchmodSync(fd, previous ? previous.mode & 0o7777 : 0o644 & ~process.umask())
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, target)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // the original error matters
    }
    const code = (error as NodeJS.ErrnoException).code
    if (code && writeInPlaceOn.has(code)) {
      return writeInPlace(target, contents, code)
    }
    throw error
  }

  // Make the rename itself survive a power cut (best effort; not possible on every system).
  try {
    const dir = openSync(folder, 'r')
    try {
      fsyncSync(dir)
    } finally {
      closeSync(dir)
    }
  } catch {
    // ignore
  }
  removeStaleTemporaryFiles(folder, name)
}

export function updateHomebridgeConfig(
  homebridge: API,
  update: (config: string) => string,
) {
  try {
    const configPath = homebridge.user.configPath(),
      config = readFileSync(configPath).toString(),
      updatedConfig = update(config)

    if (config !== updatedConfig) {
      writeFileAtomic(configPath, updatedConfig)
      return true
    }
  } catch (error) {
    logError('Failed to update Homebridge config')
    logError(error)
  }

  return false
}

function createSystemId() {
  return createHash('sha256').update(randomBytes(32)).digest('hex')
}

interface RingContext {
  systemId: string
}

export function getSystemId(homebridgeStoragePath: string) {
  const filePath = join(homebridgeStoragePath, systemIdFileName)

  try {
    const saved: unknown = JSON.parse(readFileSync(filePath).toString()),
      systemId = (saved as Partial<RingContext> | null)?.systemId
    if (typeof systemId === 'string' && systemId) {
      return systemId
    }
  } catch {
    // expect errors if file doesn't exist or is in a bad format
  }

  const systemId = createSystemId(),
    ringContext: RingContext = { systemId }

  try {
    mkdirSync(homebridgeStoragePath, { recursive: true })
    writeFileAtomic(filePath, JSON.stringify(ringContext))
  } catch (error) {
    logError('Failed to persist Ring system id')
    logError(error)
  }

  return systemId
}

/**
 * How the settings page's Ring sign-in presents itself to Ring: under the plugin's name in
 * Control Center, with the Ring system id kept in Homebridge's storage folder. Both steps of
 * the sign-in (asking for a 2FA code, then entering it) use it, so the second step stays the
 * same device to Ring even if the settings page's server restarted in between (dgreif/ring#1941).
 */
export function ringLoginIdentity(homebridgeStoragePath?: string) {
  return {
    controlCenterDisplayName,
    systemId: homebridgeStoragePath ? getSystemId(homebridgeStoragePath) : undefined,
  }
}

export function rotateSystemId(homebridgeStoragePath: string) {
  const filePath = join(homebridgeStoragePath, systemIdFileName),
    systemId = createSystemId(),
    ringContext: RingContext = { systemId }

  try {
    mkdirSync(homebridgeStoragePath, { recursive: true })
    writeFileAtomic(filePath, JSON.stringify(ringContext))
  } catch (error) {
    logError('Failed to rotate Ring system id')
    logError(error)
  }

  return systemId
}

