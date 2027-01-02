// Already applied by index.ts before this module (and so ring-client-api) is loaded; read here
// for the log line.
import { pushReceiverFix } from './push-receiver-fix.js'
import {
  RingApi,
  RingCamera,
  RingChime,
  RingDevice,
  RingDeviceCategory,
  RingDeviceType,
  RingIntercom,
} from 'ring-client-api'
import type { Location } from 'ring-client-api'
import { hap } from './hap.js'
import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge'
import { SecurityPanel } from './security-panel.js'
import { Chime } from './chime.js'
import { BrightnessOnly } from './brightness-only.js'
import { ContactSensor } from './contact-sensor.js'
import { MotionSensor } from './motion-sensor.js'
import { MotionForwarder, isMotionSource, parseMotionForward, resolveMotionSocket } from './motion-forward.js'
import { writeDeviceList, type ListedDevice } from './device-list.js'
import { Lock } from './lock.js'
import { SmokeAlarm } from './smoke-alarm.js'
import { CoAlarm } from './co-alarm.js'
import { SmokeCoListener } from './smoke-co-listener.js'
import type { RingPlatformConfig } from './config.js'
import {
  controlCenterDisplayName,
  getSystemId,
  isChildBridge,
  rotateSystemId,
  updateHomebridgeConfig,
} from './config.js'
import { Beam } from './beam.js'
import { MultiLevelSwitch } from './multi-level-switch.js'
import { Fan } from './fan.js'
import { Outlet } from './outlet.js'
import { Switch } from './switch.js'
import { Camera, isValidMotionClearSeconds } from './camera.js'
import { getLiveViewerLimit, shutDownCameraSources } from './camera-source.js'
import {
  PushHealthMonitor,
  type PushRecoveryState,
  readPushRecoveryState,
  writePushRecoveryState,
} from './push-health.js'
import { readFileSync } from 'fs'
import {
  getSessionRefreshSensorUuid,
  SessionRefreshSensor,
} from './session-refresh-sensor.js'
import { PanicButtons } from './panic-buttons.js'
import type { RefreshTokenAuth } from 'ring-client-api/rest-client'
import { logError, logInfo, useLogger } from 'ring-client-api/util'
import { createRingLogger } from './ring-logger.js'
import {
  formatDuration,
  getHomeKitRestartMinutes,
  HOMEKIT_RESTART_INTERVAL_MS,
  type HomeKitBridge,
  HomeKitConnectionMonitor,
  MAX_HOMEKIT_RESTARTS_WITHOUT_CONNECTION,
  readHomeKitRestartState,
  writeHomeKitRestartState,
} from './homekit-connections.js'
import type { BaseAccessory } from './base-accessory.js'
import { FloodFreezeSensor } from './flood-freeze-sensor.js'
import { FreezeSensor } from './freeze-sensor.js'
import { TemperatureSensor } from './temperature-sensor.js'
import { WaterSensor } from './water-sensor.js'
import { LocationModeSwitch } from './location-mode-switch.js'
import { Thermostat } from './thermostat.js'
import { UnknownZWaveSwitchSwitch } from './unknown-zwave-switch.js'
import { Intercom } from './intercom.js'
import { Valve } from './valve.js'
import { getRemovedSettings, sanitizeMediaConfig } from './media-config.js'
import { configureHksvResourceGovernor, hksvRecordingQueue } from './hksv-work-queue.js'
import {
  getMotionNotificationSensorUuid,
  setUpMotionNotificationSensor,
} from './motion-notification-sensor.js'
import { config as rxjsConfig } from 'rxjs'

// rxjs rethrows an error from a subscriber that has no error handler on a timer, where nothing
// can catch it, and that stops Homebridge and every accessory on it. Log it instead. If the error
// ended a stream (an operator such as map threw), that stream stays ended, e.g. a live view's
// audio; a subscriber that throws keeps receiving values.
// On the main bridge plugins can share one rxjs, so a handler another plugin set is kept.
rxjsConfig.onUnhandledError ??= (e) => {
  logError('Unhandled error (logged instead of stopping Homebridge):')
  logError(e)
}

type WrappedRefreshToken = {
  rt?: string
  hid?: string
  pnc?: unknown
  [key: string]: unknown
}

const ignoreHiddenDeviceTypes: string[] = [
  RingDeviceType.RingNetAdapter,
  RingDeviceType.ZigbeeAdapter,
  RingDeviceType.CodeVault,
  RingDeviceType.SecurityAccessCode,
  RingDeviceType.ZWaveAdapter,
  RingDeviceType.ZWaveExtender,
  RingDeviceType.BeamsDevice,
  RingDeviceType.PanicButton,
]

/** How long the startup check for location modes may take; no answer counts as no clear answer. */
export const LOCATION_MODES_CHECK_TIMEOUT_MS = 15_000

export const platformName = 'Ring Secure Video'
export const pluginName = 'homebridge-ring-secure-video'

/** The accessory class for a Ring alarm or smart-home device, or null for none. */
type DeviceAccessoryClass = new (
  device: RingDevice,
  accessory: PlatformAccessory,
  config: RingPlatformConfig,
) => BaseAccessory<RingDevice>

/** Makes the accessory for one Ring device (or location), on the Homebridge accessory given. */
type AccessoryFactory = (accessory: PlatformAccessory) => BaseAccessory<{ name: string }>

/** Homebridge's config.json, as far as this plugin reads it. */
interface HomebridgeConfigFile {
  platforms?: unknown
}

/** config.json's platform blocks (the ones that look like blocks). */
function platformBlocks(config: HomebridgeConfigFile): (PlatformConfig & { refreshToken?: unknown })[] {
  const { platforms } = config ?? {}
  return Array.isArray(platforms)
    ? platforms.filter((p): p is PlatformConfig => Boolean(p) && typeof p === 'object')
    : []
}

/** One HomeKit accessory to set up for a location. */
interface HapDevice {
  deviceType: string
  device: RingCamera | RingChime | RingIntercom | RingDevice | Location
  isCamera: boolean
  isIntercomVideo: boolean
  id: string
  /**
   * The id homebridge-ring gives the same device, where this plugin's differs (Ring Intercom
   * Video), so hideDeviceIds copied from it still apply.
   */
  homebridgeRingId?: string
  name: string
  createAccessory: AccessoryFactory | null
}

function getAccessoryClass(device: RingDevice): DeviceAccessoryClass | null {
  const { deviceType } = device

  if (device.data.status === 'disabled') {
    return null
  }

  switch (deviceType) {
    case RingDeviceType.ContactSensor:
    case RingDeviceType.RetrofitZone:
    case RingDeviceType.TiltSensor:
    case RingDeviceType.GlassbreakSensor:
      return ContactSensor
    case RingDeviceType.MotionSensor:
      return MotionSensor
    case RingDeviceType.FloodFreezeSensor:
      return FloodFreezeSensor
    case RingDeviceType.FreezeSensor:
      return FreezeSensor
    case RingDeviceType.SecurityPanel:
      return SecurityPanel
    case RingDeviceType.BaseStation:
    case RingDeviceType.BaseStationPro:
    case RingDeviceType.Keypad:
      return BrightnessOnly
    case RingDeviceType.SmokeAlarm:
      return SmokeAlarm
    case RingDeviceType.CoAlarm:
      return CoAlarm
    case RingDeviceType.SmokeCoListener:
    case RingDeviceType.KiddeSmokeCoAlarm:
      return SmokeCoListener
    case RingDeviceType.BeamsMotionSensor:
    case RingDeviceType.BeamsSwitch:
    case RingDeviceType.BeamsMultiLevelSwitch:
    case RingDeviceType.BeamsTransformerSwitch:
    case RingDeviceType.BeamsLightGroupSwitch:
      return Beam
    case RingDeviceType.MultiLevelSwitch:
      return device instanceof RingDevice &&
        device.categoryId === RingDeviceCategory.Fans
        ? Fan
        : MultiLevelSwitch
    case RingDeviceType.MultiLevelBulb:
      return MultiLevelSwitch
    case RingDeviceType.Switch:
      return device instanceof RingDevice &&
        device.categoryId === RingDeviceCategory.Outlets
        ? Outlet
        : Switch
    case RingDeviceType.TemperatureSensor:
      return TemperatureSensor
    case RingDeviceType.WaterSensor:
      return WaterSensor
    case RingDeviceType.Thermostat:
      return Thermostat
    case RingDeviceType.WaterValve:
      return Valve
    case RingDeviceType.UnknownZWave:
      return UnknownZWaveSwitchSwitch
  }

  if (/^lock($|\.)/.test(deviceType)) {
    return Lock
  }

  if (deviceType === RingDeviceType.Sensor) {
    // Generic sensor that could be any type of sensor, but should at least have `faulted`
    if (device.name.toLowerCase().includes('motion')) {
      return MotionSensor
    }
    return ContactSensor
  }

  return null
}

function removePushCredentialsFromRefreshToken(
  refreshToken: string,
  removeHardwareId = false,
) {
  try {
    const authConfig = JSON.parse(
      Buffer.from(refreshToken, 'base64').toString('utf8'),
    ) as WrappedRefreshToken

    if (
      !authConfig.rt ||
      (!authConfig.pnc && (!removeHardwareId || !authConfig.hid))
    ) {
      return
    }

    delete authConfig.pnc

    if (removeHardwareId) {
      delete authConfig.hid
    }

    return Buffer.from(JSON.stringify(authConfig)).toString('base64')
  } catch {
    return
  }
}

function updateRefreshTokenInConfig(
  configContents: string,
  oldRefreshToken: string,
  newRefreshToken: string,
  clearRefreshFlags: boolean,
) {
  let homebridgeConfig: HomebridgeConfigFile
  try {
    homebridgeConfig = JSON.parse(configContents) as HomebridgeConfigFile
  } catch {
    // Not JSON Homebridge could read either; replace the token where it is.
    return configContents.replace(oldRefreshToken, newRefreshToken)
  }

  const platformConfig = platformBlocks(homebridgeConfig).find(
    (platform) =>
      (platform.platform === platformName ||
        platform.platform === `${pluginName}.${platformName}`) &&
      platform.refreshToken === oldRefreshToken,
  )

  if (!platformConfig) {
    // The token was changed in the config meanwhile, or is only in another plugin's block (a
    // homebridge-ring set up with the same token): leave the file as it is.
    return configContents
  }

  platformConfig.refreshToken = newRefreshToken

  if (clearRefreshFlags) {
    platformConfig.forceRefreshRingPushCredentials = false
    platformConfig.forceRefreshRingApiSession = false
  }

  return `${JSON.stringify(homebridgeConfig, null, 4)}\n`
}

/**
 * This platform's block as saved in config.json now, if exactly one block matches and it has a
 * Ring token.
 *
 * Homebridge restarts a child bridge with the config it read when it started, not the one in
 * config.json now: after a renewal the token it hands over is out of date (and replacing it in
 * config.json would then fail), and a force setting cleared since would be on again. The block is
 * the one with this block's name on the main bridge, or, in a child bridge, on a child bridge
 * (Homebridge removes `_bridge` from the config it hands over there, so that can't tell which).
 */
export function getSavedPlatformConfig(
  api: API,
  config: PlatformConfig,
  child = isChildBridge(),
): (PlatformConfig & RingPlatformConfig & { refreshToken: string }) | undefined {
  try {
    // Always by name too: a lone block on another child bridge may be another Ring account's
    const blocks = platformBlocks(
      JSON.parse(readFileSync(api.user.configPath()).toString()) as HomebridgeConfigFile,
    ).filter(
      (block) =>
        (block.platform === platformName || block.platform === `${pluginName}.${platformName}`) &&
        Boolean(block._bridge) === child &&
        block.name === config.name,
    )
    const block = blocks.length === 1 ? blocks[0] : undefined
    return typeof block?.refreshToken === 'string' && block.refreshToken
      ? (block as PlatformConfig & RingPlatformConfig & { refreshToken: string })
      : undefined
  } catch {
    return undefined
  }
}

function clearRefreshPending(storagePath: string, update: PushRecoveryState = {}) {
  const state = readPushRecoveryState(storagePath)
  if (state.refreshPending) {
    writePushRecoveryState(storagePath, { ...state, ...update, refreshPending: false })
  }
}

/**
 * False for a token ring-client-api built from a Ring sign-in response without a refresh token
 * (its `rt`). Saving one would make every later start fail with invalid_grant until signing in
 * again, while the token it replaces may still work (dgreif/ring#1886). A token that isn't
 * ring-client-api's JSON form (an old plain refresh token) can't be checked and counts as valid.
 * ring-client-api 15 throws instead of emitting such a token; this stays as a second check.
 */
export function hasRingRefreshToken(token: string) {
  try {
    const auth: unknown = JSON.parse(Buffer.from(token, 'base64').toString())
    if (auth && typeof auth === 'object' && !Array.isArray(auth)) {
      const { rt } = auth as { rt?: unknown }
      return typeof rt === 'string' && rt !== ''
    }
  } catch {
    // Not ring-client-api's JSON form.
  }
  return token !== ''
}

let reportedTokenWithoutRt = false

function isUsableNewToken(token: string) {
  if (hasRingRefreshToken(token)) return true
  if (!reportedTokenWithoutRt) {
    reportedTokenWithoutRt = true
    logError(
      'Could not read a refresh token in Ring\'s sign-in response (this can happen with an unsupported Node.js version); the previous Ring token is kept (in config.json and for reconnecting). If this repeats, check the Node.js version and update the plugin, then sign in again in the plugin settings if needed.',
    )
  }
  return false
}

/**
 * Saves each new Ring refresh token into config.json, replacing the token that is there now.
 *
 * The token in config.json is tracked here rather than taken from ring-client-api's
 * "oldRefreshToken": after a forced refresh, ring-client-api starts from a modified token that
 * was never written to config.json, and following its old token would save only the first new
 * token and none after it (so the next start would register with Ring again). onSaved is called
 * after the first save.
 */

export function createRefreshTokenSaver(
  api: API,
  tokenInConfig: string | undefined,
  clearRefreshFlags: boolean,
  onSaved?: () => void,
) {
  let current = tokenInConfig,
    // Only with the first save: turning a force setting back on later must survive renewals.
    clearFlags = clearRefreshFlags,
    warned = false
  return ({
    oldRefreshToken,
    newRefreshToken,
  }: {
    oldRefreshToken?: string
    newRefreshToken: string
  }) => {
    const replace = current ?? oldRefreshToken
    if (!replace || newRefreshToken === replace || !isUsableNewToken(newRefreshToken)) {
      return
    }

    const saved = updateHomebridgeConfig(api, (configContents) => {
      return updateRefreshTokenInConfig(
        configContents,
        replace,
        newRefreshToken,
        clearFlags,
      )
    })
    if (saved) {
      current = newRefreshToken
      clearFlags = false
      const firstSave = onSaved
      onSaved = undefined
      firstSave?.()
    } else if (!warned) {
      // Once per run: after a new sign-in while running, every renewal would end up here.
      warned = true
      logInfo(
        'Could not save a new Ring token to config.json (it may have been changed or signed in again while running). If you did not sign in again, the next start may register with Ring again.',
      )
    }
  }
}

/** An error as a short text; ring-client-api's HTTP errors have no message, only a status. */
export function describeError(error: unknown) {
  if (error instanceof Error && error.message) return error.message
  const status = (error as { response?: { status?: number } } | undefined)?.response?.status
  if (status) return `Ring returned HTTP ${status}`
  return error instanceof Error ? error.name : String(error)
}

/**
 * A Ring error that retrying can't fix. Only an outdated Node.js. ring-client-api 15 reports a
 * Ring sign-in server outage as "Failed to refresh Ring access token (HTTP 503)" and keeps the
 * token; a token Ring rejects ends as "Refresh token is not valid", which older versions also
 * reported for an outage. Both are retried (every 10 minutes at most, a single request each time).
 */
export function isPermanentRingError(error: unknown) {
  return describeError(error).includes('too old to support')
}

/**
 * How many times connecting is retried because one location's devices couldn't be loaded for a
 * reason that may pass, while others loaded (30 s, 1 min, 2 min: 3.5 min in all). After that,
 * the locations that load are set up, and the failed one waits for a restart.
 */
export const PARTIAL_LOCATION_RETRIES = 3

/** Ring sent a location's devices too late (see getDevicesInTime). */
class DevicesTimeoutError extends Error {
  override name = 'DevicesTimeoutError'
}

/**
 * Whether loading a location's devices may work if tried again: Ring answered 408, 429 or a
 * server error (also as an error's cause), as homebridge-ring retries, or sent no devices in time.
 */
export function isTransientLocationError(error: unknown) {
  const seen = new Set<unknown>()
  let current = error
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    if (current instanceof DevicesTimeoutError) return true
    const { cause, response } = current as { cause?: unknown; response?: { status?: unknown } },
      status = response?.status
    if (typeof status === 'number' && (status === 408 || status === 429 || status >= 500)) return true
    current = cause
  }
  return false
}

/**
 * Keeps an accessory that couldn't be set up in HomeKit (its room, name and automations stay)
 * but makes it show "No Response", rather than old values and controls that silently do nothing
 * (an alarm that seems to arm).
 */
function markNotResponding(accessory: PlatformAccessory) {
  const failure = () => {
    throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
  }
  for (const service of accessory.services) {
    if (service.UUID === hap.Service.AccessoryInformation.UUID) continue
    for (const characteristic of service.characteristics) {
      characteristic.onGet(failure)
      if (characteristic.props.perms.includes(hap.Perms.PAIRED_WRITE)) {
        characteristic.onSet(failure)
      }
    }
  }
}

/**
 * How long Ring may take to send a location's devices when the plugin connects (usually a few
 * seconds). Without a limit, a location whose connection Ring never answers would hold up every
 * other location until Homebridge restarts; with it, connecting is retried a few times
 * (PARTIAL_LOCATION_RETRIES) and then the other locations are set up.
 */
export const GET_DEVICES_TIMEOUT_MS = 60_000

function getDevicesInTime(location: { name: string; getDevices: () => Promise<RingDevice[]> }) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new DevicesTimeoutError(
            `Ring sent no devices for location "${location.name}" within ${GET_DEVICES_TIMEOUT_MS / 1000} s`,
          ),
        ),
      GET_DEVICES_TIMEOUT_MS,
    )
    timer.unref?.()
  })
  return Promise.race([location.getDevices(), timeout]).finally(() => clearTimeout(timer))
}

/** Undoes markNotResponding, so that the accessory's own handlers answer HomeKit again. */
function markResponding(accessory: PlatformAccessory) {
  for (const service of accessory.services) {
    if (service.UUID === hap.Service.AccessoryInformation.UUID) continue
    for (const characteristic of service.characteristics) {
      characteristic.removeOnGet()
      characteristic.removeOnSet()
      // HAP-NodeJS keeps answering a read that failed meanwhile with its error until a value
      // is set, so a value that doesn't change (the Session Refreshed sensor's, say) would
      // keep showing No Response. Cleared here rather than with updateValue, which would send
      // a doorbell's ProgrammableSwitchEvent as a press.
      characteristic.statusCode = hap.HAPStatus.SUCCESS
    }
  }
}

/**
 * How long the cached accessories keep their last states while the first connection to Ring is
 * under way (usually a few seconds). ring-client-api retries a request that gets no answer at all
 * (no network, say) by itself, without reporting an error, so this doesn't wait for one.
 */
export const CONNECT_GRACE_MS = 30_000

/** 30 s, 1 min, 2 min, ... up to 10 min between attempts to reach Ring at startup. */
export function getRetryDelayMs(attempt: number) {
  return Math.min(30_000 * 2 ** attempt, 600_000)
}

export class RingPlatform implements DynamicPlatformPlugin {
  private readonly homebridgeAccessories: {
    [uuid: string]: PlatformAccessory
  } = {}

  public log
  public config
  public api

  constructor(
    log: Logging,
    config: PlatformConfig & RingPlatformConfig & RefreshTokenAuth,
    api: API,
  ) {
    this.log = log
    this.config = config
    this.api = api
    // Only a child bridge: the main bridge's process also holds other plugins' servers
    if (isChildBridge()) {
      this.homeKitConnections = new HomeKitConnectionMonitor(log, undefined, undefined, {
        onAbsent: (absentMs, bridge) => this.homeKitAbsent(absentMs, bridge),
        onPresent: (bridge) => this.homeKitPresent(bridge),
      })
    } else if (config && getHomeKitRestartMinutes(config) !== undefined) {
      log.warn(
        'Restart Bridge Without HomeKit (restartBridgeWithoutHomeKitMinutes) only works when the plugin runs as a child bridge; it is ignored',
      )
    }

    if (!config) {
      log.info('No configuration found for platform Ring Secure Video')
      return
    }

    if (!config.disableLogs) {
      useLogger(createRingLogger(log))
    }

    if (pushReceiverFix.result === 'failed') {
      this.log.warn(
        `Could not set Ring's push notification heartbeat (${pushReceiverFix.detail}); a dropped push connection may go unnoticed for up to 10 minutes`,
      )
    } else {
      this.log.info(`Ring push notifications: ${pushReceiverFix.detail}`)
    }

    config.cameraStatusPollingSeconds = config.cameraStatusPollingSeconds ?? 20
    config.locationModePollingSeconds = config.locationModePollingSeconds ?? 20

    // Media resources are platform-wide. Configure the singleton once before
    // cameras are constructed; individual cameras must never overwrite it.
    const { media, ignored } = sanitizeMediaConfig(config)
    for (const setting of ignored) {
      this.log.warn(
        `Ignoring the media setting ${setting.path} (expected ${setting.expectation}); the default is used instead. Correct it in the plugin settings.`,
      )
    }
    for (const { removed, replacement } of getRemovedSettings(config)) {
      this.log.warn(
        `The setting ${removed} was removed in 1.0.0 and is ignored: move its value to ${replacement} (Recording Settings) if it isn't set there yet, then delete ${removed} in the JSON editor (Config tab).`,
      )
    }
    configureHksvResourceGovernor({
      recordingConcurrency: media.recording.maxConcurrentRecordings,
      queueTimeoutMs: 30_000,
    })
    logInfo(
      `Media profile ${media.profile}: recordingConcurrency=${media.recording.maxConcurrentRecordings}, codec=${media.recording.codec}`,
    )
    // A hand-edited value the settings form wouldn't allow: said once, the default is used
    for (const [key, valid, fallback] of [
      ['hksvLiveViewers', getLiveViewerLimit(config, true) === config.hksvLiveViewers, '1 for cameras with HKSV'],
      ['motionClearSeconds', isValidMotionClearSeconds(config.motionClearSeconds), '30'],
    ] as const) {
      if (config[key] !== undefined && !valid) {
        this.log.warn(`${key} ${JSON.stringify(config[key])} is not valid; using ${fallback}`)
      }
    }

    try {
      const warn = (message: string) => this.log.warn(message),
        entries = parseMotionForward(config.motionForward, warn),
        socket = config.motionForwardSocket as unknown
      if (entries.length) {
        if (socket === undefined || socket === null || (typeof socket === 'string' && !socket.trim())) {
          // No default: the other plugin's socket has to be named
          warn(
            'Pass Motion to Another Plugin has lines, but no socket of the other plugin is set (motionForwardSocket); motion is not passed on.',
          )
        } else {
          const socketPath = resolveMotionSocket(socket, api.user.storagePath(), warn)
          if (socketPath) this.motionForwarder = new MotionForwarder(entries, socketPath, this.log)
        }
      }
    } catch (e) {
      // A bonus feature: the Ring accessories don't depend on it
      this.log.warn(`Motion forwarding is off: ${describeError(e)}`)
    }

    this.api.on('shutdown', () => {
      this.shuttingDown = true
      clearTimeout(this.retryTimer)
      clearTimeout(this.connectGraceTimer)
      this.sessionRefreshSensor?.stop()
      this.motionForwarder?.stop()
      this.homeKitConnections?.stop()
      shutDownCameraSources()
      try {
        this.ringApi?.disconnect()
      } catch (e) {
        logError(e)
      }
    })

    if (config.automaticSessionRefresh !== false) {
      this.pushHealth = new PushHealthMonitor(api.user.storagePath(), () =>
        this.refreshSessionAutomatically(),
      )
    }

    this.api.on('didFinishLaunching', () => {
      this.log.debug('didFinishLaunching')
      const saved = config.refreshToken ? getSavedPlatformConfig(api, config) : undefined
      if (saved) {
        if (saved.refreshToken !== config.refreshToken) {
          this.log.info('Using the newer Ring token saved in config.json')
          config.refreshToken = saved.refreshToken
        }
        config.forceRefreshRingPushCredentials = Boolean(saved.forceRefreshRingPushCredentials)
        config.forceRefreshRingApiSession = Boolean(saved.forceRefreshRingApiSession)
      }
      if (config.refreshToken) {
        // Nothing runs until the plugin is configured (a Homebridge rule)
        this.homeKitConnections?.start()
        void this.connectWithRetry()
      } else {
        this.log.warn(
          'Plugin is not configured. See the README of homebridge-ring-secure-video for setup instructions.',
        )
      }
    })
  }

  private retryTimer?: ReturnType<typeof setTimeout>
  private shuttingDown = false
  private devicesSetUp = false
  // The cached accessories show "No Response" until Ring can be reached
  private cachedNotResponding = false
  private connectGraceTimer?: ReturnType<typeof setTimeout>
  private ringApi?: RingApi
  private pushHealth?: PushHealthMonitor
  // Logs the HomeKit connections to this bridge (see homekit-connections.ts)
  private readonly homeKitConnections?: HomeKitConnectionMonitor

  /** How to make the accessory for `device`: cameras, chimes and intercoms, then the rest by type. */
  private accessoryFactory(
    device: RingCamera | RingChime | RingIntercom | RingDevice,
    config: RingPlatformConfig,
  ): AccessoryFactory | null {
    if (device instanceof RingCamera) {
      return (accessory) => new Camera(device, accessory, config, this.pushHealth)
    }
    if (device instanceof RingChime) {
      return (accessory) => new Chime(device, accessory, config)
    }
    if (device instanceof RingIntercom) {
      return (accessory) => new Intercom(device, accessory, config)
    }
    const DeviceAccessory = getAccessoryClass(device)
    return DeviceAccessory ? (accessory) => new DeviceAccessory(device, accessory, config) : null
  }
  private gotNewToken = false
  private sessionRefreshSensor?: SessionRefreshSensor
  private motionForwarder?: MotionForwarder
  private readonly startedAt = Date.now()

  /**
   * Ring has stopped sending push notifications: the session is refreshed at the next start (see
   * connectToApi). A child bridge restarts itself for that; Homebridge starts it again at once.
   */
  private refreshSessionAutomatically() {
    if (this.shuttingDown) return
    const reason =
      'Ring event history shows motion that Ring sent no push notification for (3 events over at least 30 minutes, none pushed)'
    if (!isChildBridge()) {
      this.log.warn(
        `${reason}; the Ring API session will be refreshed the next time Homebridge restarts (run the plugin as a child bridge to have this done automatically)`,
      )
    } else if (!getSavedPlatformConfig(this.api, this.config)) {
      // Restarted, it would get the token Homebridge read at its own start, perhaps renewed since
      this.log.warn(
        `${reason}; the Ring API session will be refreshed the next time Homebridge restarts (this child bridge restarts for it by itself only when it can find its own Ring block in config.json: give each Ring Secure Video block a name of its own)`,
      )
    } else {
      this.log.warn(
        `${reason}; restarting this child bridge to refresh the Ring API session (turn off "Automatic Ring Session Refresh" to stop this)`,
      )
      this.restartChildBridge()
    }
  }

  // So that "not restarting (again)" is logged once per time without a connection
  private homeKitRestartSkipLogged = false
  // Set when the restart state can't be saved: no restarts in this run (they couldn't be limited)
  private homeKitRestartStateUnsaved = false
  // Since when a restart has waited for recordings and live views to end
  private homeKitRestartWaitingSince?: number

  /**
   * A child bridge has had no HomeKit connection for absentMs (see homekit-connections.ts). With
   * restartBridgeWithoutHomeKitMinutes set, it restarts once that long has passed, as restarting
   * it by hand does, so that the home hub connects again: only after a home hub's connection was
   * seen (in this run, or before the restarts that brought none), not during a recording or live
   * view, at most once an hour, and no more after 2 restarts in a row that brought no
   * connection, until one comes.
   */
  homeKitAbsent(absentMs: number, { port, hubSeen }: HomeKitBridge) {
    const minutes = getHomeKitRestartMinutes(this.config)
    if (
      minutes === undefined ||
      this.shuttingDown ||
      this.homeKitRestartStateUnsaved ||
      absentMs < minutes * 60_000
    ) {
      return
    }
    const skip = (message: string) => {
      if (this.homeKitRestartSkipLogged) return
      this.homeKitRestartSkipLogged = true
      this.log.warn(message)
    }
    const storagePath = this.api.user.storagePath(),
      state = readHomeKitRestartState(storagePath, port),
      restarts = state.restartsWithoutConnection ?? 0,
      now = Date.now()
    // Without a home hub, having no connection is normal: a series starts only after one was seen
    if (!hubSeen && restarts === 0) return
    if (restarts >= MAX_HOMEKIT_RESTARTS_WITHOUT_CONNECTION) {
      skip(
        `No HomeKit connection to this bridge for ${formatDuration(absentMs)}, and ${restarts} restarts in a row brought none, so it doesn't restart again until one comes: check that the home hub is on and connected (Home app > Home Settings > Home Hubs & Bridges)`,
      )
      return
    }
    const lastRestartAt = state.lastRestartAt ?? 0
    // (a clock set back, as on a Pi before NTP, doesn't hold it up)
    if (lastRestartAt <= now && now - lastRestartAt < HOMEKIT_RESTART_INTERVAL_MS) return
    // The hub may still record or stream through a camera's own port: not in the middle of that
    const { activeRecordings, activeRingCalls } = hksvRecordingQueue.getMetrics()
    if (activeRecordings > 0 || activeRingCalls > 0) {
      this.homeKitRestartWaitingSince ??= now
      if (now - this.homeKitRestartWaitingSince >= HOMEKIT_RESTART_INTERVAL_MS) {
        skip(
          `Restart Bridge Without HomeKit has waited ${formatDuration(now - this.homeKitRestartWaitingSince)} for recordings and live views to end (${activeRecordings} recording, ${activeRingCalls} Ring call)`,
        )
      } else {
        this.log.debug('Restart Bridge Without HomeKit waits for the recordings and live views to end')
      }
      return
    }
    this.homeKitRestartWaitingSince = undefined
    // Not recorded, the restarts couldn't be limited
    if (
      !writeHomeKitRestartState(storagePath, port, {
        lastRestartAt: now,
        restartsWithoutConnection: restarts + 1,
      })
    ) {
      this.homeKitRestartStateUnsaved = true
      this.log.warn(
        'Restart Bridge Without HomeKit: not restarting in this run, as its state could not be saved in the Homebridge storage folder',
      )
      return
    }
    this.log.warn(
      `No HomeKit connection to this bridge for ${formatDuration(absentMs)}: restarting this child bridge so that the home hub connects again (Restart Bridge Without HomeKit)`,
    )
    this.restartChildBridge()
  }

  /** A HomeKit connection to the bridge: restarts without one start counting from 0 again. */
  homeKitPresent({ port }: HomeKitBridge) {
    this.homeKitRestartSkipLogged = false
    if (getHomeKitRestartMinutes(this.config) === undefined || this.homeKitRestartStateUnsaved) return
    const storagePath = this.api.user.storagePath(),
      state = readHomeKitRestartState(storagePath, port)
    if (state.restartsWithoutConnection) {
      this.homeKitRestartStateUnsaved = !writeHomeKitRestartState(storagePath, port, {
        ...state,
        restartsWithoutConnection: 0,
      })
    }
  }

  // A separate method so tests can stand in for it. Homebridge's own shutdown (SIGTERM) stops
  // the accessories cleanly, and a child bridge that ends that way is started again (at once in
  // Homebridge 2, after 7 s in 1.8).
  protected restartChildBridge() {
    process.kill(process.pid, 'SIGTERM')
  }

  /**
   * Connects to Ring, retrying later if Ring can't be reached when Homebridge starts (an outage,
   * a server error), with a fresh connection each time: until then the alarm and every other
   * accessory would stay unconnected. Not retried: an outdated Node.js, a failure once devices
   * were being set up (which would set them up twice), and anything after shutdown.
   */
  async connectWithRetry(attempt = 0): Promise<void> {
    this.connectAttempt = attempt
    if (attempt === 0) {
      this.connectGraceTimer = setTimeout(() => this.markCachedNotResponding(), CONNECT_GRACE_MS)
      this.connectGraceTimer.unref?.()
    }
    try {
      await this.connectToApi()
    } catch (e) {
      const message = describeError(e)
      this.markCachedNotResponding(isPermanentRingError(e))
      if (this.shuttingDown || this.devicesSetUp || isPermanentRingError(e)) {
        this.log.error(`Error connecting to Ring: ${message}`)
        return
      }
      const delay = getRetryDelayMs(attempt)
      this.log.error(
        `Could not connect to Ring (${message}). Trying again in ${Math.round(delay / 1000)} s.${
          message.includes('Refresh token is not valid')
            ? ' If this keeps happening, sign in again in the plugin settings.'
            : ''
        }`,
      )
      this.retryTimer = setTimeout(() => {
        void this.connectWithRetry(attempt + 1)
      }, delay)
    }
  }

  /**
   * Until Ring is reached, the cached accessories show "No Response" rather than the states they
   * had when Homebridge stopped, with controls that do nothing (an alarm that seems to arm).
   */
  private markCachedNotResponding(permanent = false) {
    clearTimeout(this.connectGraceTimer)
    if (this.shuttingDown || this.devicesSetUp || this.cachedNotResponding) return
    this.cachedNotResponding = true
    Object.values(this.homebridgeAccessories).forEach(markNotResponding)
    this.log.warn(
      `The Home app shows the Ring accessories as "No Response" ${
        permanent ? 'until this is fixed and Homebridge restarts' : 'until Ring can be reached'
      }.`,
    )
  }

  // A separate method so tests can stand in for Ring.
  protected createRingApi(options: ConstructorParameters<typeof RingApi>[0]) {
    return new RingApi(options)
  }

  configureAccessory(accessory: PlatformAccessory) {
    logInfo(
      `Configuring cached accessory ${accessory.UUID} ${accessory.displayName}`,
    )
    this.log.debug('%j', accessory)
    this.homebridgeAccessories[accessory.UUID] = accessory
  }

  // Which attempt of connectWithRetry is running (0: the first), for connectToApi
  private connectAttempt = 0

  async connectToApi() {
    const { api, config } = this,
      storagePath = api.user.storagePath(),
      // Asked for by the push check (refreshSessionAutomatically) before the last restart.
      refreshPendingInState = Boolean(readPushRecoveryState(storagePath).refreshPending),
      // Like the force settings, not again on a retry once Ring has given a new token.
      automaticRefresh =
        Boolean(this.pushHealth) && refreshPendingInState && !this.gotNewToken,
      shouldRotateRingApiSession =
        (config.forceRefreshRingApiSession || automaticRefresh) && config.refreshToken,
      systemId = shouldRotateRingApiSession
        ? rotateSystemId(storagePath)
        : getSystemId(storagePath),
      configuredHomeKitAccessoryTag = config.homeKitAccessoryTag?.trim(),
      accessoryIdSuffix = configuredHomeKitAccessoryTag
        ? `-${configuredHomeKitAccessoryTag}`
        : '',
      accessoryNameSuffix = configuredHomeKitAccessoryTag
        ? ` (${configuredHomeKitAccessoryTag})`
        : '',
      refreshTokenWithoutPushCredentials =
        (config.forceRefreshRingPushCredentials ||
          shouldRotateRingApiSession) &&
        config.refreshToken
          ? removePushCredentialsFromRefreshToken(
            config.refreshToken,
            Boolean(shouldRotateRingApiSession),
          )
          : undefined

    if (shouldRotateRingApiSession) {
      logInfo(
        automaticRefresh && !config.forceRefreshRingApiSession
          ? 'Forcing Ring API session refresh because Ring stopped sending push notifications (automatic session refresh)'
          : 'Forcing Ring API session refresh because forceRefreshRingApiSession is enabled',
      )
    }

    // Until its new token is saved, a push must not drop this run's refresh: the next start
    // would sign in with the old token again.
    if (automaticRefresh) this.pushHealth?.setHoldPending(true)
    // Asked for while the setting was on: not done later on old evidence once it is back on.
    if (refreshPendingInState && !this.pushHealth) {
      clearRefreshPending(storagePath)
    }

    if (refreshTokenWithoutPushCredentials) {
      logInfo(
        'Forcing Ring push credential refresh because Ring push credentials were removed from the startup token',
      )
    }

    const ringApi = this.createRingApi({
        controlCenterDisplayName,
        ...config,
        // The Mode accessory polls the location mode itself: ring-client-api's polling doesn't
        // catch a failed read, an unhandled rejection that can stop Homebridge
        locationModePollingSeconds: undefined,
        ...(refreshTokenWithoutPushCredentials
          ? { refreshToken: refreshTokenWithoutPushCredentials }
          : {}),
        systemId,
      })

    ringApi.onRefreshTokenUpdated.subscribe(
      createRefreshTokenSaver(
        this.api,
        config.refreshToken,
        Boolean(refreshTokenWithoutPushCredentials),
        // Cleared once the new identity's token is saved: until then the next start would
        // sign in with the old one.
        automaticRefresh
          ? () => {
            const doneAt = Date.now()
            this.pushHealth?.setHoldPending(false)
            clearRefreshPending(storagePath, { refreshDoneAt: doneAt })
            // Usually saved while connecting, before the sensor is set up (which then reads
            // refreshDoneAt); this covers a save after that.
            this.sessionRefreshSensor?.show(doneAt)
            this.log.warn(
              'Automatic Ring session refresh done: in the Ring app, Control Center > Authorized Client Devices now lists homebridge-ring-secure-video twice. Remove the older entry (keep the newest).',
            )
          }
          : undefined,
      ),
    )
    // A retry must sign in with the newest token (Ring may have replaced the old one) and must
    // not force a new identity or push registration again.
    ringApi.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
      // A broken token is not kept for reconnecting either (see hasRingRefreshToken).
      if (!isUsableNewToken(newRefreshToken)) return
      config.refreshToken = newRefreshToken
      config.forceRefreshRingPushCredentials = false
      config.forceRefreshRingApiSession = false
      this.gotNewToken = true
    })

    let locations: Location[], loadedDevices
    try {
      const found = await ringApi.getLocations()
      locations = found
      // Load the devices of every location now: if none can be loaded (a Ring error while
      // connecting to the alarm, say), a retry with a new connection may do better, and nothing
      // has been set up yet. The same if any location's failure may be temporary (a Ring
      // server error, or no devices in time), as homebridge-ring retries: a location can't be
      // loaded again on its own, as after a failed connection ring-client-api's getDevices()
      // waits forever, so the whole connection is retried. A location that fails for good
      // (no hub, say) while others work is reported below, and the others are set up.
      const loaded = await Promise.allSettled(found.map(getDevicesInTime))
      loadedDevices = loaded
      const failures = loaded.flatMap((result, i) =>
          result.status === 'rejected' ? [{ location: found[i], reason: result.reason as unknown }] : [],
        ),
        transient = failures.find(({ reason }) => isTransientLocationError(reason))
      if (failures.length && failures.length === loaded.length) {
        throw failures[0].reason
      }
      // Only for the first few attempts: a location that keeps failing must not keep the
      // others (their alarm included) offline for good, so after that they are set up.
      if (transient && this.connectAttempt < PARTIAL_LOCATION_RETRIES) {
        throw new Error(
          `the devices of location "${transient.location.name}" could not be loaded: ${describeError(transient.reason)}`,
          { cause: transient.reason },
        )
      }
    } catch (e) {
      // A retry starts over with a new connection.
      ringApi.disconnect()
      throw e
    }
    if (this.shuttingDown) {
      ringApi.disconnect()
      return
    }
    this.devicesSetUp = true
    this.ringApi = ringApi
    clearTimeout(this.connectGraceTimer)
    if (this.cachedNotResponding) {
      this.cachedNotResponding = false
      Object.values(this.homebridgeAccessories).forEach(markResponding)
    }

    const cachedAccessoryIds = Object.keys(this.homebridgeAccessories),
      platformAccessories: PlatformAccessory[] = [],
      externalAccessories: PlatformAccessory[] = [],
      activeAccessoryIds: string[] = []

    logInfo('Found the following locations:')

    locations.forEach((location) => {
      logInfo(`  locationId: ${location.id} - ${location.name}`)
    })

    // One location (or device) that fails to set up must not stop the others, the alarm
    // included; its cached accessories are kept rather than removed as stale.
    const listedDevices: ListedDevice[] = []
    const locationResults = await Promise.allSettled(
      locations.map(async (location, locationIndex) => {
        const loaded = loadedDevices[locationIndex]
        if (loaded.status === 'rejected') throw loaded.reason
        const devices = loaded.value,
          { cameras, chimes, intercoms } = location,
          allDevices = [...devices, ...cameras, ...chimes, ...intercoms],
          securityPanel = devices.find(
            (x) => x.deviceType === RingDeviceType.SecurityPanel,
          ),
          hapDevices = allDevices.map((device): HapDevice => {
            const isCamera = device instanceof RingCamera,
              isIntercomVideo =
                device instanceof RingIntercom &&
                device.deviceType === 'intercom_handset_video',
              cameraIdentitySalt =
                isCamera && config.externalCameraIdSalt
                  ? `-${config.externalCameraIdSalt}`
                  : '',
              // 'camera' forces bridged cameras from old plugin version to be seen as "stale"
              // 'intercam' gives Ring Intercom Video a distinct external-accessory UUID
              cameraIdDifferentiator = isCamera
                ? 'camera'
                : isIntercomVideo
                  ? 'intercam'
                  : '',
              createAccessory = this.accessoryFactory(device, config)

            return {
              deviceType: device.deviceType as string,
              device,
              isCamera,
              isIntercomVideo,
              id:
                device.id.toString() +
                cameraIdDifferentiator +
                cameraIdentitySalt +
                accessoryIdSuffix,
              // Not for cameras with externalCameraIdSalt: the salt is there to keep them apart
              // from the id homebridge-ring gives them, which hideDeviceIds may hold on purpose.
              homebridgeRingId: isIntercomVideo ? device.id.toString() + accessoryIdSuffix : undefined,
              name: device.name + accessoryNameSuffix,
              createAccessory,
            }
          }),
          hideDeviceIds = config.hideDeviceIds || [],
          onlyDeviceTypes = config.onlyDeviceTypes?.length
            ? config.onlyDeviceTypes
            : undefined

        if (config.showPanicButtons && securityPanel) {
          hapDevices.push({
            deviceType: securityPanel.deviceType,
            device: securityPanel,
            isCamera: false,
            isIntercomVideo: false,
            id: securityPanel.id.toString() + 'panic' + accessoryIdSuffix,
            name: 'Panic Buttons' + accessoryNameSuffix,
            createAccessory: (accessory: PlatformAccessory) =>
              new PanicButtons(securityPanel, accessory, config),
          })
        }

        const modeId = location.id + 'mode' + accessoryIdSuffix
        let hasModes = false
        if (config.locationModePollingSeconds) {
          let modesTimer: ReturnType<typeof setTimeout> | undefined
          try {
            // Time-limited: ring-client-api keeps retrying without an answer (during an outage, or
            // some Ring errors), which would hold up every accessory's setup
            hasModes = await Promise.race([
              location.supportsLocationModeSwitching(),
              new Promise<never>((_, reject) => {
                modesTimer = setTimeout(
                  () => reject(new Error(`no answer within ${LOCATION_MODES_CHECK_TIMEOUT_MS / 1000} s`)),
                  LOCATION_MODES_CHECK_TIMEOUT_MS,
                )
              }),
            ])
          } catch (e) {
            // No clear answer from Ring: a Mode accessory already in HomeKit stays (with its room
            // and automations) instead of being removed as stale. Only Ring saying the location
            // has no modes removes it.
            hasModes = Boolean(this.homebridgeAccessories[hap.uuid.generate(modeId)])
            logError(
              `Couldn't check whether ${location.name} has location modes${
                hasModes ? ', so its Mode accessory stays as it is' : ''
              }: ${e instanceof Error ? e.message : String(e)}`,
            )
          } finally {
            clearTimeout(modesTimer)
          }
        }
        if (hasModes) {
          hapDevices.push({
            deviceType: 'location.mode',
            device: location,
            isCamera: false,
            isIntercomVideo: false,
            id: modeId,
            name: location.name + ' Mode' + accessoryNameSuffix,
            createAccessory: (accessory: PlatformAccessory) =>
              new LocationModeSwitch(location, accessory, config),
          })
        }

        // Before the hiding below: a sensor hidden from HomeKit can still be forwarded
        this.motionForwarder?.attach(
          // The id the log shows (and hideDeviceIds takes), not the raw one
          hapDevices.map(({ device, id, name }) => ({ device, id: hap.uuid.generate(id), name })),
        )

        logInfo(
          `Configuring ${cameras.length} cameras and ${hapDevices.length} devices for location "${location.name}" - locationId: ${location.id}`,
        )
        hapDevices.forEach(
          ({
            deviceType,
            device,
            isCamera,
            isIntercomVideo,
            id,
            homebridgeRingId,
            name,
            createAccessory,
          }) => {
            const uuid = hap.uuid.generate(id),
              homebridgeRingUuid = homebridgeRingId && hap.uuid.generate(homebridgeRingId),
              displayName = name
            try {
              const hidden =
                !createAccessory ||
                (config.hideLightGroups &&
                  deviceType === RingDeviceType.BeamsLightGroupSwitch) ||
                hideDeviceIds.includes(uuid) ||
                !!(homebridgeRingUuid && hideDeviceIds.includes(homebridgeRingUuid)) ||
                !!(onlyDeviceTypes && !onlyDeviceTypes.includes(deviceType))
              listedDevices.push({
                id: uuid,
                name: (device as { name?: string }).name ?? name,
                kind: deviceType,
                hidden,
                motion: isMotionSource(device),
              })

              if (hidden) {
                if (!ignoreHiddenDeviceTypes.includes(deviceType)) {
                  logInfo(`Hidden accessory ${uuid} ${deviceType} ${displayName}`)
                }
                return
              }

              if (isCamera && this.homebridgeAccessories[uuid]) {
                // Camera was previously bridged.  Remove it from the platform so that it can be added as an external accessory
                this.log.warn(
                  `Camera ${displayName} was previously bridged. You will need to manually pair it as a new accessory.`,
                )
                this.api.unregisterPlatformAccessories(pluginName, platformName, [
                  this.homebridgeAccessories[uuid],
                ])
                delete this.homebridgeAccessories[uuid]
              }

              let addTo: PlatformAccessory[] | undefined
              const createHomebridgeAccessory = () => {
                  const category = isCamera
                    ? hap.Categories.CAMERA
                    : isIntercomVideo
                      ? hap.Categories.VIDEO_DOORBELL
                      : hap.Categories.SECURITY_SYSTEM

                  const accessory = new api.platformAccessory(
                    displayName,
                    uuid,
                    category,
                  )

                  if (isCamera) {
                    logInfo(
                      `Configured camera ${uuid} ${deviceType} ${displayName}`,
                    )
                    addTo = externalAccessories
                  } else if (isIntercomVideo) {
                    logInfo(
                      `Configured Ring Intercom Video ${uuid} ${deviceType} ${displayName}`,
                    )
                    addTo = externalAccessories
                  } else {
                    logInfo(
                      `Adding new accessory ${uuid} ${deviceType} ${displayName}`,
                    )
                    addTo = platformAccessories
                  }

                  return accessory
                },
                homebridgeAccessory =
                  this.homebridgeAccessories[uuid] || createHomebridgeAccessory(),
                accessory = createAccessory(homebridgeAccessory)
              accessory.initBase()

              // Registered only once set up: a half-built accessory isn't added to HomeKit.
              addTo?.push(homebridgeAccessory)
              this.homebridgeAccessories[uuid] = homebridgeAccessory
              activeAccessoryIds.push(uuid)

              if (
                config.cameraMotionNotificationSensor &&
                accessory instanceof Camera &&
                accessory.motionDetected
              ) {
                const sensorUuid = getMotionNotificationSensorUuid(id),
                  sensorName = `${displayName} Motion`
                let sensorAccessory = this.homebridgeAccessories[sensorUuid]

                if (!sensorAccessory) {
                  sensorAccessory = new api.platformAccessory(
                    sensorName,
                    sensorUuid,
                    hap.Categories.SENSOR,
                  )
                  logInfo(`Adding motion notification sensor ${sensorUuid} ${sensorName}`)
                }

                setUpMotionNotificationSensor(
                  sensorAccessory,
                  sensorName,
                  `${device.id}-motion`,
                  accessory.motionDetected,
                )
                if (!this.homebridgeAccessories[sensorUuid]) {
                  platformAccessories.push(sensorAccessory)
                }
                this.homebridgeAccessories[sensorUuid] = sensorAccessory
                activeAccessoryIds.push(sensorUuid)
              }
            } catch (e) {
              this.log.error(
                `Could not set up ${displayName} (${deviceType}): ${describeError(e)}. The other accessories are unaffected; restart Homebridge to try again.`,
              )
              const cached = this.homebridgeAccessories[uuid]
              if (cached) markNotResponding(cached)
              // Keep it (and a motion sensor it had) in HomeKit rather than removing it as stale.
              activeAccessoryIds.push(
                uuid,
                getMotionNotificationSensorUuid(id),
              )
            }
          },
        )
      }),
    )

    // Only when every location is set up: a line for a device of one that failed is no typo
    const allLocationsSetUp = locationResults.every((result) => result.status === 'fulfilled')
    if (allLocationsSetUp) this.motionForwarder?.reportUnmatched()
    // For the Devices tab of the settings page; a failure to save it is of no consequence.
    // A location that failed has no devices in it: the page is told, so it can say so.
    writeDeviceList(api.user.storagePath(), listedDevices, !allLocationsSetUp)

    // Opens after an automatic session refresh, so the Home app can notify.
    if (this.pushHealth && config.sessionRefreshSensor) {
      const sensorUuid = getSessionRefreshSensorUuid(
          `ring-secure-video${accessoryIdSuffix}`,
        ),
        sensorName = `Ring Session Refreshed${accessoryNameSuffix}`
      let sensorAccessory = this.homebridgeAccessories[sensorUuid]
      if (!sensorAccessory) {
        sensorAccessory = new api.platformAccessory(sensorName, sensorUuid, hap.Categories.SENSOR)
        logInfo(`Adding session refresh sensor ${sensorUuid} ${sensorName}`)
        platformAccessories.push(sensorAccessory)
        this.homebridgeAccessories[sensorUuid] = sensorAccessory
      }
      this.sessionRefreshSensor = new SessionRefreshSensor(
        sensorAccessory,
        sensorName,
        this.startedAt,
      )
      this.sessionRefreshSensor.show(readPushRecoveryState(storagePath).refreshDoneAt)
      activeAccessoryIds.push(sensorUuid)
    }

    const failedLocations = locations.filter(
      (_, i) => locationResults[i].status === 'rejected',
    )
    locationResults.forEach((result, i) => {
      if (result.status === 'rejected') {
        const reason: unknown = result.reason
        this.log.error(
          `Could not set up the devices of location "${locations[i].name}": ${describeError(reason)}. Restart Homebridge to try again.`,
        )
      }
    })

    if (platformAccessories.length) {
      api.registerPlatformAccessories(
        pluginName,
        platformName,
        platformAccessories,
      )
    }

    if (externalAccessories.length) {
      // Each gets a HomeKit port of its own: the ports listening until now are the bridge's
      this.homeKitConnections?.captureBridgePorts()
      api.publishExternalAccessories(pluginName, externalAccessories)
    }

    // With a location that failed, which cached accessories belong to it is unknown: keep all,
    // showing "No Response" until a restart sets them up.
    if (failedLocations.length) {
      cachedAccessoryIds
        .filter((cachedId) => !activeAccessoryIds.includes(cachedId))
        .forEach((id) => markNotResponding(this.homebridgeAccessories[id]))
    }
    const staleAccessories = failedLocations.length
      ? []
      : cachedAccessoryIds
          .filter((cachedId) => !activeAccessoryIds.includes(cachedId))
          .map((id) => this.homebridgeAccessories[id])

    staleAccessories.forEach((staleAccessory) => {
      logInfo(
        `Removing stale cached accessory ${staleAccessory.UUID} ${staleAccessory.displayName}`,
      )
    })

    if (staleAccessories.length) {
      this.api.unregisterPlatformAccessories(
        pluginName,
        platformName,
        staleAccessories,
      )
    }

  }
}
