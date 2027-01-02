import { BaseDeviceAccessory } from './base-device-accessory.js'
import type { RingDevice, RingDeviceData } from 'ring-client-api'
import { distinctUntilChanged, skip } from 'rxjs/operators'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import type { PlatformAccessory } from 'homebridge'
import { waitForConnection } from './ring-command.js'

// How long a lock/unlock request from HomeKit is shown while waiting for Ring to report it
export const LOCK_TARGET_TIMEOUT_MS = 30_000

function getCurrentState({ locked }: RingDeviceData) {
  const {
    Characteristic: { LockCurrentState: State },
  } = hap

  switch (locked) {
    case 'unlocked':
      return State.UNSECURED
    case 'locked':
      return State.SECURED
    case 'jammed':
      return State.JAMMED
    default:
      return State.UNKNOWN
  }
}

export class Lock extends BaseDeviceAccessory {
  private targetState?: number
  private targetTimer?: ReturnType<typeof setTimeout>
  private targetRequestId = 0
  private showTarget?: (value: number) => void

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

    // Ring reported a new lock state (the requested one, a jam, or a change by hand): any
    // target HomeKit was waiting for is over, and the target follows Ring's state again.
    // (Storing the derived target here, as upstream does, would keep a jam's "locked" target
    // pending, and a lock then unlocked by hand would show "Locking…".)
    this.device.onData
      .pipe(
        distinctUntilChanged((a, b) => a.locked === b.locked),
        skip(1),
      )
      .subscribe(() => {
        this.clearTargetState()
      })

    this.registerCharacteristic({
      characteristicType: Characteristic.LockCurrentState,
      serviceType: Service.LockMechanism,
      getValue: (data) => {
        const state = getCurrentState(data)

        if (state === this.targetState) {
          this.clearTargetState()
        }

        return state
      },
    })

    this.showTarget = this.registerCharacteristic({
      characteristicType: Characteristic.LockTargetState,
      serviceType: Service.LockMechanism,
      getValue: (data) => this.getTargetState(data),
      setValue: (value) => this.setTargetState(value),
      // A command that can't be sent within a few seconds is an error in the Home app
      errorToHome: true,
    })
  }

  async setTargetState(state: number) {
    const {
        Characteristic: { LockTargetState: State },
      } = hap,
      command = state === State.SECURED ? 'lock' : 'unlock'

    this.clearTargetState()
    const requestId = ++this.targetRequestId
    if (state !== getCurrentState(this.device.data)) {
      this.targetState = state
      // If Ring never reports a new state (the command was lost, or the lock ignored it), the
      // lock's state is shown again, instead of "Locking…" or "Unlocking…" until the next one
      this.targetTimer = setTimeout(() => {
        this.targetTimer = undefined
        this.targetState = undefined
        this.showTarget?.(this.getTargetState(this.device.data))
      }, LOCK_TARGET_TIMEOUT_MS)
      // nothing to wait for when Homebridge stops
      this.targetTimer.unref?.()
    }

    // Sent now or not at all: ring-client-api would wait for its connection without a limit, and
    // during an internet outage send the command, and open the lock, when the internet returns
    const connecting = waitForConnection(
      this.device.location,
      `${command === 'lock' ? 'Locking' : 'Unlocking'} ${this.device.name}`,
    )
    if (connecting) {
      try {
        await connecting
      } catch (error) {
        if (requestId === this.targetRequestId) {
          this.clearTargetState()
          this.showTarget?.(this.getTargetState(this.device.data))
        }
        throw error
      }
      // A newer request while waiting for the connection replaces this one: only it is sent
      if (requestId !== this.targetRequestId) return
    }

    // A command that couldn't be sent to the Ring hub (ring-client-api 15 reports it,
    // dgreif/ring#1938) shows the lock's state again at once instead of after the timeout,
    // unless a newer request was made meanwhile
    return this.device.sendCommand(`lock.${command}`).catch((error: unknown) => {
      if (requestId === this.targetRequestId) {
        this.clearTargetState()
        this.showTarget?.(this.getTargetState(this.device.data))
      }
      throw error
    })
  }

  private clearTargetState() {
    clearTimeout(this.targetTimer)
    this.targetTimer = undefined
    this.targetState = undefined
  }

  getTargetState(data: RingDeviceData) {
    if (this.targetState !== undefined) {
      return this.targetState
    }

    const {
      Characteristic: { LockCurrentState, LockTargetState },
    } = hap
    const currentState = getCurrentState(data)

    if (
      currentState === LockCurrentState.JAMMED ||
      currentState === LockCurrentState.UNKNOWN
    ) {
      return LockTargetState.SECURED
    }

    return currentState
  }
}
