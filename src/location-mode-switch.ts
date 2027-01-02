import type { Location, LocationMode } from 'ring-client-api'
import { distinctUntilChanged, take, timeout } from 'rxjs/operators'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import { logError, logInfo } from 'ring-client-api/util'
import { BaseAccessory } from './base-accessory.js'
import { logRejection } from './log-rejection.js'
import { toError } from './errors.js'
import type { RingRestClient } from 'ring-client-api/rest-client'
import { appApi } from 'ring-client-api/rest-client'
import { sendRestCommand } from './ring-command.js'
import { firstValueFrom, of } from 'rxjs'
import type {
  PlatformAccessory,
  CharacteristicGetCallback,
  CharacteristicSetCallback,
  CharacteristicValue,
} from 'homebridge'
import { CharacteristicEventTypes } from 'homebridge'

/**
 * How long a HomeKit status read waits for Ring's first mode report. Homebridge warns about
 * an accessory slow to respond from 3 s, so the read gives up before that.
 */
export const LOCATION_MODE_READ_TIMEOUT_MS = 2500

function getStateFromMode(mode: LocationMode) {
  const {
    Characteristic: { SecuritySystemCurrentState: State },
  } = hap

  switch (mode) {
    case 'away':
      return State.AWAY_ARM
    case 'home':
      return State.STAY_ARM
    // 'disabled' (modes turned off for the location) and 'unset' (none chosen yet): nothing is armed
    case 'disarmed':
    case 'disabled':
    case 'unset':
      return State.DISARMED
  }
}

export class LocationModeSwitch extends BaseAccessory<Location> {
  private targetState: CharacteristicValue | undefined
  private modeRequestId = 0
  public device

  private readonly location
  public readonly accessory
  public readonly config

  private modePoll?: ReturnType<typeof setInterval>
  private readingMode = false

  /**
   * Asks Ring for the mode (the answer arrives on onLocationMode); a failure is logged. One read
   * at a time: during an outage ring-client-api keeps retrying a read until the internet returns.
   */
  private readMode() {
    if (this.readingMode) return
    this.readingMode = true
    this.location
      .getLocationMode()
      .catch((e: unknown) => {
        logError(`Failed to retrieve location mode for ${this.location.name}`)
        logError(e)
      })
      .finally(() => {
        this.readingMode = false
      })
  }

  /**
   * ring-client-api's setLocationMode, sent so that it gives up (sendRestCommand): the library's
   * own request is retried without a limit, and would change the mode when the internet returns.
   */
  private async setLocationMode(mode: LocationMode) {
    const { restClient } = this.location as unknown as { restClient: RingRestClient },
      response = await sendRestCommand<{ mode: LocationMode }>(
        restClient,
        { method: 'POST', url: appApi(`mode/location/${this.location.id}`), json: { mode } },
        `Setting ${this.location.name} Mode to ${mode}`,
      )
    if (response?.mode) this.location.onLocationMode.next(response.mode)
    return response
  }

  constructor(
    location: Location,
    accessory: PlatformAccessory,
    config: RingPlatformConfig,
  ) {
    super()
    this.location = location
    this.accessory = accessory
    this.config = config
    this.device = location // for use in BaseAccessory

    // Polled here rather than by ring-client-api, whose polling doesn't catch a failed read (an
    // unhandled rejection can stop Homebridge). One read at a time: during an outage ring-client-api
    // keeps retrying a read until the internet returns.
    const pollingSeconds = config.locationModePollingSeconds
    if (pollingSeconds) {
      this.modePoll = setInterval(() => this.readMode(), pollingSeconds * 1000)
      this.modePoll.unref?.()
    }

    const {
        Characteristic,
        Service: { SecuritySystem, AccessoryInformation },
      } = hap,
      accessoryName = location.name + ' Mode',
      service = this.getService(SecuritySystem, accessoryName),
      currentState = service.getCharacteristic(
        Characteristic.SecuritySystemCurrentState,
      ),
      targetState = service.getCharacteristic(
        Characteristic.SecuritySystemTargetState,
      ),
      // Time-limited: with no mode known yet (Ring unreachable at startup), a change from HomeKit
      // isn't held back until Ring answers, possibly hours later, and then sent
      getCurrentMode = async () => {
        try {
          return await firstValueFrom(
            location.onLocationMode.pipe(timeout({ first: LOCATION_MODE_READ_TIMEOUT_MS })),
          )
        } catch {
          throw new Error(`Ring hasn't reported the ${location.name} mode, so the change was not sent`)
        }
      },
      getCurrentState = async () => getStateFromMode(await getCurrentMode()),
      // For HomeKit's reads: Ring's mode, or "No Response" if Ring hasn't reported one yet
      // (slow or unreachable at startup) rather than leaving the read unanswered.
      readCurrentState = async () => {
        try {
          return getStateFromMode(
            await firstValueFrom(
              location.onLocationMode.pipe(timeout({ first: LOCATION_MODE_READ_TIMEOUT_MS })),
            ),
          )
        } catch {
          throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
        }
      }

    location.onLocationMode.pipe(distinctUntilChanged()).subscribe((mode) => {
      const state = getStateFromMode(mode)

      if (state === this.targetState) {
        this.targetState = undefined
      }

      if (this.targetState === undefined) {
        targetState.updateValue(state)
      }

      currentState.updateValue(state)
    })

    currentState.on(
      CharacteristicEventTypes.GET,
      logRejection(`Reading the ${location.name} mode`, async (callback: CharacteristicGetCallback) => {
        this.readMode()
        let state
        try {
          state = await readCurrentState()
        } catch (e) {
          callback(toError(e))
          return
        }

        if (state === this.targetState) {
          this.targetState = undefined
        }

        callback(null, state)
      }),
    )

    targetState.on(
      CharacteristicEventTypes.GET,
      logRejection(`Reading the ${location.name} target mode`, async (callback: CharacteristicGetCallback) => {
        if (this.targetState !== undefined) {
          callback(null, this.targetState)
          return
        }
        try {
          callback(null, await readCurrentState())
        } catch (e) {
          callback(toError(e))
        }
      }),
    )

    targetState.on(
      CharacteristicEventTypes.SET,
      logRejection(`Setting the ${location.name} mode`, async (
        state: CharacteristicValue,
        callback: CharacteristicSetCallback,
      ) => {
        const {
            Characteristic: { SecuritySystemTargetState: State },
          } = hap,
          requestId = ++this.modeRequestId

        callback()

        try {
          const current = await getCurrentState()
          if (requestId !== this.modeRequestId) {
            return
          }

          if (state === State.NIGHT_ARM) {
            state = State.STAY_ARM
            // Ring doesn't have night mode, so switch over to stay mode
            setTimeout(() => {
              if (requestId === this.modeRequestId) {
                targetState.updateValue(state)
              }
            }, 100)
          }

          if (state === current) {
            this.targetState = undefined
            return
          }

          this.targetState = state

          if (state === State.AWAY_ARM) {
            logInfo(`Setting ${this.location.name} Mode to away`)
            await this.setLocationMode('away')
          } else if (state === State.DISARM) {
            logInfo(`Setting ${this.location.name} Mode to disarmed`)
            await this.setLocationMode('disarmed')
          } else {
            logInfo(`Setting ${this.location.name} Mode to home`)
            await this.setLocationMode('home')
          }
        } catch (e) {
          logError('Failed to set location mode for ' + location.name)
          logError(e)

          if (requestId !== this.modeRequestId) {
            return
          }

          // Ring's last mode, without waiting for one: or (none known) the one HomeKit last showed
          let current = currentState.value as number
          location.onLocationMode
            .pipe(take(1))
            .subscribe((mode) => {
              current = getStateFromMode(mode)
            })
            .unsubscribe()
          if (requestId === this.modeRequestId) {
            this.targetState = undefined
            this.modeRequestId++
            targetState.updateValue(current)
          }
        }
      }),
    )

    targetState.setProps({
      validValues: [
        Characteristic.SecuritySystemTargetState.AWAY_ARM,
        Characteristic.SecuritySystemTargetState.STAY_ARM,
        Characteristic.SecuritySystemTargetState.DISARM,
      ],
    })

    this.registerObservableCharacteristic({
      characteristicType: Characteristic.Manufacturer,
      serviceType: AccessoryInformation,
      onValue: of('Ring'),
    })

    this.registerObservableCharacteristic({
      characteristicType: Characteristic.Model,
      serviceType: AccessoryInformation,
      onValue: of('Location Mode'),
    })
    this.registerObservableCharacteristic({
      characteristicType: Characteristic.SerialNumber,
      serviceType: AccessoryInformation,
      onValue: of('N/A'),
    })
  }
}
