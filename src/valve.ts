import { BaseDeviceAccessory } from './base-device-accessory.js'
import type { RingDevice } from 'ring-client-api'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import type { PlatformAccessory } from 'homebridge'
import { logInfo } from 'ring-client-api/util'
import { waitForConnection } from './ring-command.js'

export class Valve extends BaseDeviceAccessory {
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

    this.registerCharacteristic({
      characteristicType: Characteristic.On,
      serviceType: Service.Switch,
      getValue: (data) => this.isOpen(data.valveState),
      setValue: (value) => this.setOnState(value),
    })
  }

  isOpen(status: RingDevice['data']['valveState']): boolean {
    if (status === 'open') {
      return true
    }
    return false
  }

  async setOnState(on: boolean) {
    logInfo(`Turning ${this.device.name} ${on ? 'On' : 'Off'}`)
    // Sent now or not at all (see waitForConnection): not opening the water hours later
    await waitForConnection(this.device.location, `Turning ${this.device.name} ${on ? 'on' : 'off'}`)
    if (on) {
      return this.device.sendCommand('valve.open')
    }
    return this.device.sendCommand('valve.close')
  }
}
