import type { RingDevice, RingDeviceData, AlarmState, Location } from 'ring-client-api'
import { DispatchSignalType } from 'ring-client-api'
import type { RingRestClient } from 'ring-client-api/rest-client'
import { appApi } from 'ring-client-api/rest-client'
import { generateUuid } from 'ring-client-api/util'
import { sendRestCommand, waitForConnection } from './ring-command.js'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import { BaseDataAccessory } from './base-data-accessory.js'
import type { PlatformAccessory } from 'homebridge'
import { logInfo } from 'ring-client-api/util'

const burglarStates: AlarmState[] = [
    'burglar-alarm',
    'user-verified-burglar-alarm',
    'burglar-accelerated-alarm',
  ],
  fireStates: AlarmState[] = [
    'fire-alarm',
    'user-verified-co-or-fire-alarm',
    'fire-accelerated-alarm',
  ]

function matchesAnyAlarmState(
  { alarmInfo }: RingDeviceData,
  targetStates: AlarmState[],
) {
  return Boolean(alarmInfo && targetStates.includes(alarmInfo.state))
}

const burglarAlarmName = 'Burglar Alarm',
  fireAlarmName = 'Fire Alarm'

/**
 * ring-client-api's Location.triggerAlarm(), sent so that it gives up (sendRestCommand): the
 * library's own request is retried without a limit, so a panic tapped during an internet outage
 * would reach Ring's monitoring when the internet returns.
 */
export function triggerPanic(location: Location, signalType: DispatchSignalType, what: string) {
  const now = Date.now(),
    baseStation = location.assets?.find((asset) => asset.kind === 'base_station_v1')
  if (!baseStation) {
    return Promise.reject(new Error('Cannot dispatch panic events without an alarm base station'))
  }
  const { restClient } = location as unknown as { restClient: RingRestClient }
  return sendRestCommand(
    restClient,
    {
      method: 'POST',
      url: appApi(`rs/monitoring/accounts/${location.id}/assets/${baseStation.uuid}/userAlarm`),
      json: { alarmSessionUuid: generateUuid(), currentTsMs: now, eventOccurredTime: now, signalType },
    },
    what,
  )
}

/** A disarm from a panic switch: sent now or not at all (see waitForConnection). */
async function disarm(location: Location, what: string) {
  await waitForConnection(location, what)
  return location.setAlarmMode('none')
}

export class PanicButtons extends BaseDataAccessory<RingDevice> {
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

    const { Characteristic, Service } = hap,
      locationName = device.location.name

    this.registerCharacteristic({
      characteristicType: Characteristic.On,
      serviceType: Service.Switch,
      serviceSubType: 'Burglar',
      name: burglarAlarmName,
      getValue: (data) => matchesAnyAlarmState(data, burglarStates),
      setValue: (on) => {
        if (on) {
          logInfo(`Burglar Alarm activated for ${locationName}`)
          return triggerPanic(this.device.location, DispatchSignalType.Burglar, `Burglar Alarm for ${locationName}`)
        }

        logInfo(`Burglar Alarm turned off for ${locationName}`)
        return disarm(this.device.location, `Turning off the Burglar Alarm for ${locationName}`)
      },
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.Name,
      serviceType: Service.Switch,
      serviceSubType: 'Burglar',
      name: burglarAlarmName,
      getValue: () => burglarAlarmName,
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.ConfiguredName,
      serviceType: Service.Switch,
      serviceSubType: 'Burglar',
      name: burglarAlarmName,
      getValue: () => burglarAlarmName,
    })

    this.registerCharacteristic({
      characteristicType: Characteristic.On,
      serviceType: Service.Switch,
      serviceSubType: 'Fire',
      name: fireAlarmName,
      getValue: (data) => matchesAnyAlarmState(data, fireStates),
      setValue: (on) => {
        if (on) {
          logInfo(`Fire Alarm activated for ${locationName}`)
          return triggerPanic(this.device.location, DispatchSignalType.Fire, `Fire Alarm for ${locationName}`)
        }

        logInfo(`Fire Alarm turned off for ${locationName}`)
        return disarm(this.device.location, `Turning off the Fire Alarm for ${locationName}`)
      },
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.Name,
      serviceType: Service.Switch,
      serviceSubType: 'Fire',
      name: fireAlarmName,
      getValue: () => fireAlarmName,
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.ConfiguredName,
      serviceType: Service.Switch,
      serviceSubType: 'Fire',
      name: fireAlarmName,
      getValue: () => fireAlarmName,
    })
  }

  override initBase() {
    const { Characteristic, Service } = hap

    this.registerCharacteristic({
      characteristicType: Characteristic.Manufacturer,
      serviceType: Service.AccessoryInformation,
      getValue: (data) => data.manufacturerName || 'Ring',
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.Model,
      serviceType: Service.AccessoryInformation,
      getValue: () => 'Panic Buttons for ' + this.device.location.name,
    })
    this.registerCharacteristic({
      characteristicType: Characteristic.SerialNumber,
      serviceType: Service.AccessoryInformation,
      getValue: () => 'None',
    })

    super.initBase()
  }
}
