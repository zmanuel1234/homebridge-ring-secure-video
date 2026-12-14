import type { RingIntercom } from 'ring-client-api'
import { RingCamera } from 'ring-client-api'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import type { PlatformAccessory } from 'homebridge'
import { BaseDataAccessory } from './base-data-accessory.js'
import { logError, logInfo } from 'ring-client-api/util'
import { exhaustMap, filter, map, share, throttleTime } from 'rxjs/operators'
import { EMPTY, interval, merge, Subject } from 'rxjs'
import { CameraSource, isHksvEnabled } from './camera-source.js'
import type { RingRestClient } from 'ring-client-api/rest-client'
import type { StreamingSession } from 'ring-client-api/streaming/streaming-session'

/**
 * The parts of ring-client-api's RingIntercom that its types mark private but that are public at
 * run time (compiled JavaScript has no private fields here): the REST client and the doorbot URL.
 */
interface IntercomInternals {
  restClient: RingRestClient
  doorbotUrl(path: string): string
}
const internals = (device: RingIntercom) => device as unknown as IntercomInternals

/** A ding from Ring's active-dings endpoint (the fields used here). */
interface ActiveDing {
  id: string | number
  doorbot_id: string | number
  kind: string
}

/** The camera proxy for Ring Intercom Video, with the plugin's pre-warm. */
type IntercomVideoProxy = RingCamera & { preWarmCamera(): void }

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
  const { restClient, doorbotUrl } = internals(device)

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
  // Pre-warm support: start the WebRTC call the moment a ding is detected so
  // the camera is already streaming when HKSV requests the recording.
  let preWarmedCall: Promise<StreamingSession> | null = null
  let preWarmCleanup: ReturnType<typeof setTimeout> | null = null

  const realStartLiveCall = () => RingCamera.prototype.startLiveCall.call(proxy)

  define('startLiveCall', () => {
    if (preWarmedCall) {
      const call = preWarmedCall
      preWarmedCall = null
      if (preWarmCleanup) {
        clearTimeout(preWarmCleanup)
        preWarmCleanup = null
      }
      logInfo(`${device.name}: using pre-warmed camera session for recording`)
      return call
    }
    return realStartLiveCall()
  })

  define('preWarmCamera', () => {
    if (preWarmedCall) return
    logInfo(`${device.name}: pre-warming camera connection`)
    const call = realStartLiveCall()
    preWarmedCall = call
    // Handled here, so a call that fails before anything awaits it isn't an unhandled rejection
    // (which stops Homebridge); a recording then starts its own call instead of this failed one.
    call.catch((e) => {
      if (preWarmedCall !== call) return
      logError(`${device.name}: pre-warmed camera connection failed`)
      logError(e)
      preWarmedCall = null
      if (preWarmCleanup) {
        clearTimeout(preWarmCleanup)
        preWarmCleanup = null
      }
    })
    // Clean up if HKSV doesn't claim it within 20 seconds. Taken out of the slot first, so a
    // recording arriving while it still connects starts its own call rather than get this one
    // stopped under it, and a newer pre-warm isn't cleared by this one's timer.
    preWarmCleanup = setTimeout(() => {
      if (preWarmedCall !== call) return
      preWarmedCall = null
      preWarmCleanup = null
      call
        .then((session) => session.stop())
        .catch(() => undefined) // a failed call has nothing to stop
    }, 20000)
  })

  // Override getSnapshot: intercom uses the same doorbots snapshot endpoint as cameras.
  // After a successful fetch, mark hasSnapshotWithinLifetime=true so CameraSource
  // doesn't fire a redundant reload on every HomeKit snapshot request.
  define('getSnapshot', async (_options?: { uuid?: string }) => {
    try {
      const snapshot = await restClient.request<Buffer>({
        url: doorbotUrl.call(device, 'snapshot'),
        responseType: 'buffer',
      })
      define('hasSnapshotWithinLifetime', true)
      setTimeout(() => {
        define('hasSnapshotWithinLifetime', false)
      }, proxy.snapshotLifeTime)
      return snapshot
    } catch {
      throw new Error(`Snapshot not available for ${device.name}`)
    }
  })

  return proxy
}

/** How often Intercom Video asks Ring for an active ding (its ding pushes don't arrive). */
const DING_POLL_INTERVAL_MS = 5000

export class Intercom extends BaseDataAccessory<RingIntercom> {
  private unlocking = false
  private unlockTimeout?: ReturnType<typeof setTimeout>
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
    let intercomVideoProxy: IntercomVideoProxy | null = null
    if (isIntercomVideo) {
      const cameraProxy = createIntercomVideoProxy(device)
      intercomVideoProxy = cameraProxy
      const cameraSource = new CameraSource(cameraProxy, config)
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
        let lastDingId: string | undefined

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
              filter((active: ActiveDing[]) => {
                const ding = active.find(
                  (d) =>
                    String(d.doorbot_id) === String(device.id) &&
                    d.kind === 'ding',
                )
                if (!ding) return false
                if (String(ding.id) === lastDingId) return false
                lastDingId = String(ding.id)
                return true
              }),
              map(() => undefined as void),
            )

        // share() makes this hot: one polling interval, one lastDingId,
        // emission fans out to all subscribers (doorbell service + auto-open)
        return merge(device.onDing, polled).pipe(share())
      })(),
      onDoorbellPressed = onDingDetected.pipe(
        throttleTime(3000),
        map(() => {
          logInfo(`Doorbell pressed on ${device.name} — sending HomeKit event`)
          return ProgrammableSwitchEvent.SINGLE_PRESS
        }),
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
      setValue: async (state: number) => {
        clearTimeout(this.unlockTimeout)

        if (state === LockTargetState.UNSECURED) {
          logInfo(`Unlocking ${device.name}`)
          this.unlocking = true

          try {
            const response = await device.unlock()
            logInfo(`Unlock response: ${JSON.stringify(response)}`)
            markAsUnlocked()
          } catch (e) {
            logError(e)
            this.unlocking = false
            syncLockState()
          }
        } else {
          // If the user locks the door from the home app, we can't do anything but set the states back to "locked"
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
        device
          .unlock()
          .then((response) =>
            logInfo(`Auto-open unlock response: ${JSON.stringify(response)}`),
          )
          .catch(logError)
        markAsUnlocked()
      }
    })

    // Pre-warm the camera WebRTC connection on every ding so HKSV recording
    // gets live video instead of black frames.
    // Only with HKSV: recordings are what it is for (a live view opened within 20 s would also
    // use it), and without HKSV it would open a Ring live call on every ding that usually nothing
    // claims.
    if (
      intercomVideoProxy &&
      isHksvEnabled(config, intercomVideoProxy.operatingOnBattery)
    ) {
      const proxy = intercomVideoProxy
      onDingDetected.subscribe(() => {
        proxy.preWarmCamera()
      })
    }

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
