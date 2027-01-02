import type { PlatformAccessory } from 'homebridge'
import type { Observable } from 'rxjs'
import { combineLatest } from 'rxjs'
import { distinctUntilChanged, filter, map, switchMap } from 'rxjs/operators'

import type { RingDevice, ThermostatMode } from 'ring-client-api'
import { RingDeviceType } from 'ring-client-api'
import { logDebug, logError, logInfo } from 'ring-client-api/util'
import { BaseDeviceAccessory } from './base-device-accessory.js'
import type { RingPlatformConfig } from './config.js'
import { hap } from './hap.js'

export class Thermostat extends BaseDeviceAccessory {
  private onTemperature: Observable<number | undefined>

  public readonly device
  public readonly accessory
  public readonly config

  constructor(
    device: RingDevice,
    accessory: PlatformAccessory,
    config: RingPlatformConfig,
  ) {
    super()

    this.device = device
    this.accessory = accessory
    this.config = config

    const { Characteristic, Service } = hap

    // Component Device (Temperature Sensor)

    this.onTemperature = this.device.onComponentDevices.pipe(
      switchMap((devices) => {
        const temperatureSensor = devices.find(
          ({ deviceType }) => deviceType === RingDeviceType.TemperatureSensor,
        )
        if (!temperatureSensor) {
          return []
        }
        logDebug(
          `Discovered a component temperature sensor for ${this.device.name}`,
        )
        return temperatureSensor.onData.pipe(
          map(({ celsius: temperature }) => {
            logDebug(
              `Component temperature sensor for ${this.device.name} reported ${temperature} degrees`,
            )
            return temperature
          }),
          distinctUntilChanged(),
        )
      }),
    )

    // Required Characteristics

    this.registerObservableCharacteristic({
      characteristicType: Characteristic.CurrentHeatingCoolingState,
      serviceType: Service.Thermostat,
      onValue: combineLatest([this.onTemperature, this.device.onData]).pipe(
        map(([temperature, { setPoint, mode }]) => {
          if (mode === 'off') {
            // The thermostat is set to 'off', so the thermostat is neither heating nor cooling
            return Characteristic.CurrentHeatingCoolingState.OFF
          }

          if (!temperature || !setPoint) {
            logError(
              `Could not determine 'CurrentHeatingCoolingState' for ${this.device.name} given temperature: ${temperature}, set point: ${setPoint} and mode: ${mode}. Reporting 'off' state as a fallback.`,
            )
            return Characteristic.CurrentHeatingCoolingState.OFF
          }
          // Checking with a threshold to avoid floating point weirdness
          const currentTemperatureEqualsTarget =
              Math.abs(temperature - setPoint) < 0.1,
            currentTemperatureIsHigherThanTarget =
              temperature - setPoint >= 0.1,
            currentTemperatureIsLowerThanTarget = temperature - setPoint <= -0.1

          if (currentTemperatureEqualsTarget) {
            // The target temperature has been reached, so the thermostat is neither heating nor cooling
            return Characteristic.CurrentHeatingCoolingState.OFF
          }
          if (currentTemperatureIsHigherThanTarget && mode === 'cool') {
            // The current temperature is higher than the target temperature,
            // and the thermostat is set to 'cool', so the thermostat is cooling
            return Characteristic.CurrentHeatingCoolingState.COOL
          }
          if (
            currentTemperatureIsLowerThanTarget &&
            (mode === 'heat' || mode === 'aux')
          ) {
            // The current temperature is lower than the target temperature,
            // and the thermostat is set to 'heat' or 'aux' (emergency heat), so the thermostat is heating
            return Characteristic.CurrentHeatingCoolingState.HEAT
          }
          // The current temperature is either higher or lower than the target temperature,
          // but the current thermostat mode would only increase the difference,
          // so the thermostat is neither heating nor cooling
          return Characteristic.CurrentHeatingCoolingState.OFF
        }),
      ),
    })

    this.registerCharacteristic({
      characteristicType: Characteristic.TargetHeatingCoolingState,
      serviceType: Service.Thermostat,
      getValue: ({ mode }) => {
        switch (mode) {
          case 'off':
            return Characteristic.TargetHeatingCoolingState.OFF
          case 'heat':
          case 'aux':
            return Characteristic.TargetHeatingCoolingState.HEAT
          case 'cool':
            return Characteristic.TargetHeatingCoolingState.COOL
        }
      },
      setValue: (targetHeatingCoolingState: number) => {
        const mode: ThermostatMode | undefined = (():
          | ThermostatMode
          | undefined => {
          switch (targetHeatingCoolingState) {
            case Characteristic.TargetHeatingCoolingState.OFF:
              return 'off'
            case Characteristic.TargetHeatingCoolingState.HEAT:
              return 'heat'
            case Characteristic.TargetHeatingCoolingState.COOL:
              return 'cool'
            default:
              return
          }
        })()
        if (!mode) {
          logError(
            `Couldn’t match ${targetHeatingCoolingState} to a recognized mode string.`,
          )
          return
        }
        logInfo(`Setting ${this.device.name} mode to ${mode}`)

        return this.device.setInfo({ device: { v1: { mode } } })
      },
    })
    // Only allow 'TargetHeatingCoolingState's which can be mapped to Ring modes
    // Specifically, this omits .AUTO
    this.getService(Service.Thermostat)
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .setProps({
        validValues: [
          Characteristic.TargetHeatingCoolingState.OFF,
          Characteristic.TargetHeatingCoolingState.HEAT,
          Characteristic.TargetHeatingCoolingState.COOL,
        ],
      })

    this.registerObservableCharacteristic({
      characteristicType: Characteristic.CurrentTemperature,
      serviceType: Service.Thermostat,
      onValue: this.onTemperature.pipe(
        // No reading: the Home app keeps the last one, rather than a made-up 22 °C. 0 °C is a reading.
        filter((temperature) => {
          const known = temperature !== undefined && temperature !== null && Number.isFinite(Number(temperature))
          if (!known) {
            logError(`Could not determine 'CurrentTemperature' for ${this.device.name} given temperature: ${temperature}. Keeping the last one.`)
          }
          return known
        }),
        // Documentation: https://developers.homebridge.io/#/characteristic/CurrentTemperature
        // 'Characteristic.CurrentTemperature' supports 0.1 increments
        map((temperature) => Number(Number(temperature).toFixed(1))),
      ),
    })

    this.registerCharacteristic({
      characteristicType: Characteristic.TargetTemperature,
      serviceType: Service.Thermostat,
      getValue: ({ setPoint }) => {
        return setPoint
      },
      setValue: (setPoint: number) => {
        logInfo(`Setting ${this.device.name} target temperature to ${setPoint}`)

        // Documentation: https://developers.homebridge.io/#/characteristic/TargetTemperature
        // 'Characteristic.TargetTemperature' has a valid range from 10 to 38 degrees celsius,
        // but devices may support a different range. When limits differ, accept the more strict.
        const setPointMin = Math.max(this.device.data.setPointMin || 10, 10),
          setPointMax = Math.min(this.device.data.setPointMax || 38, 38)

        if (setPoint < setPointMin || setPoint > setPointMax) {
          logError(
            `Ignoring request to set ${this.device.name} target temperature to ${setPoint}. Target temperature must be between ${setPointMin} and ${setPointMax}.`,
          )
          return
        }

        return this.device.setInfo({ device: { v1: { setPoint } } })
      },
      // A temperature slider sends a value for every step it passes: only the last one, once
      // it has settled, goes to Ring (as for brightness and fan speed)
      setValueDebounceTime: 500,
    })
    if (this.device.data.setPointMin || this.device.data.setPointMax) {
      // Documentation: https://developers.homebridge.io/#/characteristic/TargetTemperature
      // 'Characteristic.TargetTemperature' has a valid range from 10 to 38 degrees celsius,
      // but devices may support a different range. When limits differ, accept the more strict.
      const setPointMin = Math.max(this.device.data.setPointMin || 10, 10),
        setPointMax = Math.min(this.device.data.setPointMax || 38, 38)
      logDebug(
        `Setting ${this.device.name} target temperature range to ${setPointMin}–${setPointMax}`,
      )
      this.getService(Service.Thermostat)
        .getCharacteristic(Characteristic.TargetTemperature)
        .setProps({
          minValue: setPointMin,
          maxValue: setPointMax,
          validValueRanges: [setPointMin, setPointMax],
        })
    }

    this.registerCharacteristic({
      characteristicType: Characteristic.TemperatureDisplayUnits,
      serviceType: Service.Thermostat,
      getValue: () => {
        // Neither thermostats nor their component devices (e.g. temperature sensors)
        // appear to include the unit preference. Hardcoding Fahrenheit as the default.
        return Characteristic.TemperatureDisplayUnits.FAHRENHEIT
      },
      setValue: () => {
        // noop
        // Setting display unit is unsupported
      },
    })
    // Setting 'TemperatureDisplayUnits' is unsupported by the Ring API.
    // We’ve defaulted to Fahrenheit above, so only allowing .FAHRENHEIT.
    this.getService(Service.Thermostat)
      .getCharacteristic(Characteristic.TemperatureDisplayUnits)
      .setProps({
        validValues: [Characteristic.TemperatureDisplayUnits.FAHRENHEIT],
      })
  }
}
