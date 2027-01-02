import type { RingIntercom } from 'ring-client-api'
import { RingCamera } from 'ring-client-api'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import type { PlatformAccessory } from 'homebridge'
import { BaseDataAccessory } from './base-data-accessory.js'
import { logError, logInfo } from 'ring-client-api/util'
import { concatMap, exhaustMap, filter, map, share, throttleTime } from 'rxjs/operators'
import { EMPTY, interval, merge, Subject } from 'rxjs'
import { CameraSource, isHksvEnabled } from './camera-source.js'
import type { RingRestClient } from 'ring-client-api/rest-client'
import { commandsApi } from 'ring-client-api/rest-client'
import { sendRestCommand } from './ring-command.js'

/**
 * The parts of ring-client-api's RingIntercom that its types mark private but that are public at
 * run time (compiled JavaScript has no private fields here): the REST client.
 */
interface IntercomInternals {
  restClient: RingRestClient
}
const internals = (device: RingIntercom) => device as unknown as IntercomInternals

/** A ding from Ring's active-dings endpoint (the fields used here). */
interface ActiveDing {
  id: string | number
  doorbot_id: string | number
  kind: string
}

/** The camera proxy for Ring Intercom Video. */
type IntercomVideoProxy = RingCamera

/**
 * Creates a RingCamera-compatible proxy for a Ring Intercom Video device.
 * Ring Intercom Video is classified as RingIntercom by ring-client-api but has a
 * real camera. We use Object.create(RingCamera.prototype) so that startLiveCall()
 * and createStreamingConnection() are inherited and work with the intercom's
 * restClient and device id (Ring's signalling server uses the same doorbot_id
 * scheme for video intercoms as for cameras).
 */
function createIntercomVideoProxy(device: RingIntercom): IntercomVideoProxy {
  const proxy = Object.create(RingCamera.prototype) as IntercomVideoProxy
  const { restClient } = internals(device)

  // RingCamera defines several properties (e.g. `name`, `id`) as getter-only on its
  // prototype. Object.assign would try to set them via the prototype setter and throw.
  // Object.defineProperty defines own properties directly on the proxy instance,
  // shadowing the prototype getters without triggering them.
  const define = (key: string, value: unknown) =>
    Object.defineProperty(proxy, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    })

  define('id', device.id)
  define('name', device.name)
  define('deviceType', device.deviceType)
  define('data', {
    kind: device.deviceType,
    device_id: String(device.id),
    settings: {
      live_view_disabled: false,
      motion_detection_enabled: true,
    },
    metadata: {},
  })
  define('restClient', restClient)
  define('isRingEdgeEnabled', false)
  define('hasBattery', device.batteryLevel !== null)
  // Read through to the device so offline/online changes after startup are seen
  Object.defineProperty(proxy, 'isOffline', {
    get: () => device.isOffline,
    configurable: true,
    enumerable: true,
  })
  define('snapshotsAreBlocked', false)
  define('hasSnapshotWithinLifetime', false)
  define('snapshotLifeTime', 55000) // camera stays active ~1 min after a ring
  define('canTakeSnapshotWhileRecording', false)
  define('latestNotificationSnapshotUuid', undefined)
  define('onNewNotification', new Subject<never>())
  define('onMotionDetected', new Subject<boolean>())
  define('onDoorbellPressed', device.onDing)
  define('onBatteryLevel', device.onBatteryLevel)
  define('onInHomeDoorbellStatus', new Subject<boolean | undefined>())
  define('hasLowBattery', false)
  define('isCharging', false)
  define('isDoorbot', true)
  define('hasLight', false)
  define('hasSiren', false)
  define('hasInHomeDoorbell', false)
  define('model', 'Ring Intercom Video')
  // Ring has no snapshot for Ring Intercom Video (its snapshot endpoint answers 404, and its
  // Visitor Snapshot needs a Ring subscription), so CameraSource takes frames from its call
  // instead (dgreif/ring has no camera for intercoms). Nothing asks Ring for one.
  define('snapshotsFromStream', true)
  define('getSnapshot', () =>
    Promise.reject(new Error(`Ring has no snapshot for ${device.name}; it comes from the stream`)),
  )

  return proxy
}

/**
 * How long a ring's HomeKit event waits for the frame taken from the call (a few seconds), so
 * the notification shows the visitor; after that it goes with a "Someone Rang" image instead.
 */
export const RING_SNAPSHOT_WAIT_MS = 6000

/**
 * How long the call a ring opens (for its snapshot) stays open afterwards with HKSV on, so the
 * recording the ring starts gets the call already streaming instead of black frames. This is
 * what the plugin's earlier "pre-warm" did; the snapshot now opens that call.
 */
export const RING_CALL_HOLD_MS = 20000

function waitAtMost<T>(promise: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** How a press reached the plugin: Ring's push, or the check of the active dings (with its id). */
interface DingDetection {
  source: 'push' | 'check'
  dingId?: string
}

function describeDetection({ source, dingId }: DingDetection) {
  return source === 'push' ? 'push' : `check, ding ${dingId}`
}

/** How many ding ids the check remembers (it sees each active ding for a minute or so). */
const SEEN_DING_IDS_KEPT = 50

/**
 * A press reported once by Ring's push and once by the check of the active dings counts once,
 * if the two are at most this far apart (the check runs every DING_POLL_INTERVAL_MS, and its
 * request can take a few seconds). By design, a second press within that time that only the
 * check sees (its push lost) is taken for the first.
 */
export const SAME_PRESS_MS = 15_000

/** How often Intercom Video asks Ring for an active ding (its ding pushes don't always arrive). */
const DING_POLL_INTERVAL_MS = 5000

/**
 * ring-client-api's RingIntercom.unlock(), sent so that it gives up (sendRestCommand): the library's
 * own request is retried without a limit, and would open the door when the internet returns.
 */
export function unlockDoor(device: RingIntercom, cancel?: AbortSignal) {
  const { restClient } = device as unknown as { restClient: RingRestClient }
  return sendRestCommand(
    restClient,
    {
      method: 'PUT',
      url: commandsApi(`devices/${device.id}/device_rpc`),
      json: {
        command_name: 'device_rpc',
        request: {
          jsonrpc: '2.0',
          method: 'unlock_door',
          params: { door_id: 0, user_id: 0 },
        },
      },
    },
    `Unlocking ${device.name}`,
    cancel,
  )
}

export class Intercom extends BaseDataAccessory<RingIntercom> {
  private unlocking = false
  private unlockTimeout?: ReturnType<typeof setTimeout>
  /** An unlock from HomeKit not yet answered by Ring: a lock from HomeKit cancels it. */
  private unlockRequest?: AbortController
  private autoOpen = false

  public readonly device
  public readonly accessory
  public readonly config

  constructor(
    device: RingIntercom,
    accessory: PlatformAccessory,
    config: RingPlatformConfig,
  ) {
    super()

    this.device = device
    this.accessory = accessory
    this.config = config

    const { Characteristic, Service } = hap,
      isIntercomVideo = device.deviceType === 'intercom_handset_video'

    // Set up camera streaming for Ring Intercom Video before other services
    let intercomVideoProxy: IntercomVideoProxy | null = null,
      intercomCameraSource: CameraSource | null = null
    if (isIntercomVideo) {
      const cameraProxy = createIntercomVideoProxy(device)
      intercomVideoProxy = cameraProxy
      const cameraSource = new CameraSource(cameraProxy, config)
      intercomCameraSource = cameraSource
      accessory.configureController(cameraSource.controller)

      this.registerCharacteristic({
        characteristicType: Characteristic.Mute,
        serviceType: Service.Microphone,
        getValue: () => false,
      })

      this.registerCharacteristic({
        characteristicType: Characteristic.Mute,
        serviceType: Service.Speaker,
        getValue: () => false,
      })

      logInfo(`Camera streaming enabled for Ring Intercom Video: ${device.name}`)
    }

    const lockService = this.getService(Service.LockMechanism),
      { LockCurrentState, LockTargetState, ProgrammableSwitchEvent } =
        Characteristic,
      // Ring Intercom Video ding events may arrive as camera-style FCM push
      // notifications (different category than RingIntercom.onDing expects),
      // so onDing never fires. Poll Ring's active-dings endpoint as a reliable
      // fallback — it reflects the current ring in real time (unlike the history
      // endpoint which can lag by ~60 seconds). Only Intercom Video needs it; a request
      // still running when the next one is due skips that one rather than piling up.
      onDingDetected = (() => {
        // Ding ids the check has seen (the latest, kept a while), so a ding still active is
        // not a new press, and an older one still listed can't hide a new one
        const seenDingIds = new Set<string>()

        const polled = !isIntercomVideo
          ? EMPTY
          : interval(DING_POLL_INTERVAL_MS).pipe(
              exhaustMap(async () => {
                try {
                  const active = await internals(device).restClient.request<ActiveDing[] | null>({
                    url: 'https://api.ring.com/clients_api/dings/active',
                  })
                  return Array.isArray(active) ? active : []
                } catch {
                  return []
                }
              }),
              map((active: ActiveDing[]): DingDetection | undefined => {
                const newIds = active
                  .filter((d) => String(d.doorbot_id) === String(device.id) && d.kind === 'ding')
                  .map((d) => String(d.id))
                  .filter((id) => !seenDingIds.has(id))
                for (const id of newIds) seenDingIds.add(id)
                while (seenDingIds.size > SEEN_DING_IDS_KEPT) {
                  seenDingIds.delete(seenDingIds.values().next().value as string)
                }
                // several new at once are one press as far as HomeKit can tell
                return newIds.length ? { source: 'check', dingId: newIds[0] } : undefined
              }),
              filter((detection): detection is DingDetection => detection !== undefined),
            )

        // One press can reach the plugin both ways: Ring's push, and the next check of the
        // active dings (seen 5 s apart on a real Intercom Video, #156). A detection from the
        // other source within SAME_PRESS_MS of the last one is that same press; a second push,
        // or a new ding found by the check alone, still counts.
        let lastSource: DingDetection['source'] | undefined,
          lastDetectedAt = 0
        const onePerPress = filter((detection: DingDetection) => {
          const now = Date.now()
          if (lastSource && detection.source !== lastSource && now - lastDetectedAt < SAME_PRESS_MS) {
            logInfo(`${device.name}: ${describeDetection(detection)} is the press already counted`)
            return false
          }
          lastSource = detection.source
          lastDetectedAt = now
          return true
        })

        // share() makes this hot: one polling interval, one set of seen ids,
        // emission fans out to all subscribers (doorbell service + auto-open)
        return merge(device.onDing.pipe(map((): DingDetection => ({ source: 'push' }))), polled).pipe(
          onePerPress,
          share(),
        )
      })(),
      onDoorbellPressed = onDingDetected.pipe(
        throttleTime(3000),
        // Intercom Video: a frame from the call is taken first, so the notification HomeKit
        // shows for the press has the visitor in it (for at most RING_SNAPSHOT_WAIT_MS)
        concatMap(async (detection: DingDetection) => {
          if (intercomCameraSource) {
            await waitAtMost(
              intercomCameraSource.captureStreamSnapshot(
                'ring',
                // the call stays open for the HKSV recording the ring starts
                intercomVideoProxy && isHksvEnabled(config, intercomVideoProxy.operatingOnBattery)
                  ? RING_CALL_HOLD_MS
                  : 0,
              ),
              RING_SNAPSHOT_WAIT_MS,
            )
          }
          logInfo(`Doorbell pressed on ${device.name} (${describeDetection(detection)}) — sending HomeKit event`)
          return ProgrammableSwitchEvent.SINGLE_PRESS
        }),
        // one frame and one event per ring for both subscribers (Doorbell and the button switch)
        share(),
      ),
      syncLockState = () => {
        const state = this.getLockState()
        lockService
          .getCharacteristic(Characteristic.LockCurrentState)
          .updateValue(state)
        lockService
          .getCharacteristic(Characteristic.LockTargetState)
          .updateValue(state)
      },
      markAsUnlocked = () => {
        // Mark the lock as unlocked, wait 5 seconds, then mark it as locked again
        clearTimeout(this.unlockTimeout)
        this.unlocking = true

        // Update current state to reflect that the lock is unlocked
        syncLockState()

        // Leave the door in an "unlocked" state for 5 seconds
        // After that, set the lock back to "locked" for both current and target state
        this.unlockTimeout = setTimeout(() => {
          this.unlocking = false
          syncLockState()
        }, 5000)
      }

    // Subscribe to unlock events coming from push notifications, which will catch an unlock from the Ring app
    device.onUnlocked.subscribe(markAsUnlocked)

    // Lock Service
    this.registerCharacteristic({
      characteristicType: LockCurrentState,
      serviceType: lockService,
      getValue: () => this.getLockState(),
      requestUpdate: () => device.requestUpdate(),
    })
    this.registerCharacteristic({
      characteristicType: LockTargetState,
      serviceType: lockService,
      getValue: () => this.getLockState(),
      // An unlock that doesn't reach Ring within a few seconds is an error in the Home app
      errorToHome: true,
      setValue: async (state: number) => {
        clearTimeout(this.unlockTimeout)
        // cancels an unlock still on its way (it ends quietly below: this request says what's wanted)
        this.unlockRequest?.abort()
        this.unlockRequest = undefined

        if (state === LockTargetState.UNSECURED) {
          logInfo(`Unlocking ${device.name}`)
          this.unlocking = true
          const request = (this.unlockRequest = new AbortController())

          try {
            const response = await unlockDoor(device, request.signal)
            logInfo(`Unlock response: ${JSON.stringify(response)}`)
            markAsUnlocked()
          } catch (e) {
            // Not sent (no answer within a few seconds, or cancelled by a lock): the door stays shut
            if (request.signal.aborted && this.unlockRequest !== request) {
              // cancelled by a lock or a newer unlock, which already shows the state: not an error
              logInfo(`Unlocking ${device.name} cancelled before it was sent`)
              return
            }
            if (this.unlockRequest === request) {
              this.unlocking = false
              syncLockState()
            }
            throw e
          } finally {
            if (this.unlockRequest === request) this.unlockRequest = undefined
          }
        } else {
          // A lock from the Home app cancels an unlock still on its way (above); Ring can't lock
          // the door, so the states are set back to "locked"
          this.unlocking = false
          lockService
            .getCharacteristic(Characteristic.LockCurrentState)
            .updateValue(this.getLockState())
        }
      },
    })
    // For audio-only intercom the lock is the main function; for video intercom
    // the camera controller owns the primary-service role so HomeKit routes
    // doorbell events (and HomePod chimes) correctly.
    if (!isIntercomVideo) {
      lockService.setPrimaryService(true)
    }

    // Auto-Open Switch — when on, automatically unlocks the door on every ring
    this.registerCharacteristic({
      characteristicType: Characteristic.On,
      serviceType: Service.Switch,
      serviceSubType: 'AutoOpen',
      name: device.name + ' Auto Open',
      getValue: () => this.autoOpen,
      setValue: (value: boolean) => {
        this.autoOpen = value
        logInfo(`${device.name} auto-open ${value ? 'enabled' : 'disabled'}`)
      },
    })

    onDingDetected.pipe(throttleTime(15000)).subscribe(() => {
      if (this.autoOpen) {
        logInfo(`Auto-opening ${device.name}`)
        unlockDoor(device)
          .then((response) =>
            logInfo(`Auto-open unlock response: ${JSON.stringify(response)}`),
          )
          .catch(logError)
        markAsUnlocked()
      }
    })

    // Doorbell Service
    this.registerObservableCharacteristic({
      characteristicType: ProgrammableSwitchEvent,
      serviceType: Service.Doorbell,
      onValue: onDoorbellPressed,
    })

    // Programmable Switch Service, for automations on a press, as homebridge-ring has on every
    // intercom. The video variant is shown as a doorbell camera, so like cameras it follows
    // hideDoorbellSwitch.
    if (!isIntercomVideo || !config.hideDoorbellSwitch) {
      const programableSwitchService = this.getService(
        Service.StatelessProgrammableSwitch,
      )
      this.registerObservableCharacteristic({
        characteristicType: ProgrammableSwitchEvent,
        serviceType: programableSwitchService,
        onValue: onDoorbellPressed,
      })
      programableSwitchService
        .getCharacteristic(ProgrammableSwitchEvent)
        .setProps({
          maxValue: ProgrammableSwitchEvent.SINGLE_PRESS,
        })
    }

    // Battery Service
    if (device.batteryLevel !== null) {
      this.registerObservableCharacteristic({
        characteristicType: Characteristic.BatteryLevel,
        serviceType: Service.Battery,
        onValue: device.onBatteryLevel.pipe(
          map((batteryLevel) => {
            return batteryLevel === null ? 100 : batteryLevel
          }),
        ),
        requestUpdate: () => device.requestUpdate(),
      })
    }

    // Accessory Information Service
    this.registerCharacteristic({
      characteristicType: Characteristic.Manufacturer,
      serviceType: Service.AccessoryInformation,
      getValue: () => 'Ring',
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.Model,
      serviceType: Service.AccessoryInformation,
      getValue: () =>
        isIntercomVideo ? 'Ring Intercom Video' : 'Ring Intercom',
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.SerialNumber,
      serviceType: Service.AccessoryInformation,
      getValue: (data) => data.device_id || 'Unknown',
    })
  }

  private getLockState() {
    const {
      Characteristic: { LockCurrentState: State },
    } = hap
    return this.unlocking ? State.UNSECURED : State.SECURED
  }
}
