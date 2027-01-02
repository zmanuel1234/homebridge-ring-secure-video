import { hap } from './hap.js'
import { shareReplay, take } from 'rxjs/operators'
import type { Observable } from 'rxjs'
import { firstValueFrom } from 'rxjs'
import type { RingPlatformConfig } from './config.js'
import type {
  Characteristic,
  PlatformAccessory,
  Service,
  CharacteristicGetCallback,
  CharacteristicValue,
  CharacteristicSetCallback,
  WithUUID,
} from 'homebridge'
import { CharacteristicEventTypes } from 'homebridge'
import { logError, logInfo } from 'ring-client-api/util'
import { logRejection } from './log-rejection.js'
import { toError } from './errors.js'

function isServiceInstance(
  serviceType: WithUUID<typeof Service> | Service,
): serviceType is Service {
  return typeof serviceType === 'object'
}

export type CharacteristicType = WithUUID<{ new (): Characteristic }>
export type ServiceType = WithUUID<typeof Service> | Service

export abstract class BaseAccessory<T extends { name: string }> {
  abstract readonly device: T
  abstract readonly accessory: PlatformAccessory
  abstract readonly config: RingPlatformConfig
  private servicesInUse: Service[] = []

  protected markServiceInUse(service?: Service) {
    if (service && !this.servicesInUse.includes(service)) {
      this.servicesInUse.push(service)
    }
  }

  initBase() {
    this.pruneUnusedServices()
  }

  getService(
    serviceType: ServiceType,
    name = this.device.name,
    subType?: string,
  ) {
    if (isServiceInstance(serviceType)) {
      return serviceType
    }

    const existingService = subType
        ? this.accessory.getServiceById(serviceType, subType)
        : this.accessory.getService(serviceType),
      service =
        existingService ||
        this.accessory.addService(serviceType, name, subType!)

    if (!this.servicesInUse.includes(service)) {
      this.servicesInUse.push(service)
    }

    return service
  }

  registerObservableCharacteristic<U extends CharacteristicValue>({
    characteristicType,
    serviceType,
    serviceSubType,
    onValue,
    setValue,
    name,
    requestUpdate,
  }: {
    characteristicType: CharacteristicType
    serviceType: ServiceType
    serviceSubType?: string
    onValue: Observable<U>
    setValue?: (value: U) => unknown
    name?: string
    requestUpdate?: () => unknown
  }) {
    const service = this.getService(serviceType, name, serviceSubType),
      characteristic = service.getCharacteristic(characteristicType),
      onCachedValue = onValue.pipe(shareReplay(1))
    let lastReported: U | undefined,
      setRequestId = 0

    onCachedValue.subscribe((value) => {
      lastReported = value
      characteristic.updateValue(value)
    })

    if (requestUpdate) {
      // Only register for GET if an async request should be made to get an updated value
      onCachedValue.pipe(take(1)).subscribe(() => {
        // allow GET once a value is cached
        characteristic.on(
          CharacteristicEventTypes.GET,
          logRejection(`Reading ${this.device.name}`, async (callback: CharacteristicGetCallback) => {
            try {
              const value = await firstValueFrom(onCachedValue)
              callback(null, value)
              requestUpdate()
            } catch (e) {
              callback(toError(e))
            }
          }),
        )
      })
    }

    if (setValue) {
      characteristic.on(
        CharacteristicEventTypes.SET,
        (
          newValue: CharacteristicValue,
          callback: CharacteristicSetCallback,
        ) => {
          const requestId = ++setRequestId
          Promise.resolve()
            .then(() => setValue(newValue as U))
            .catch((e: unknown) => {
              logError(e)
              // Ring failed it: show what Ring last reported, unless a newer write came meanwhile
              if (requestId === setRequestId && lastReported !== undefined) {
                characteristic.updateValue(lastReported)
              }
            })
          callback()
        },
      )
    }
  }

  pruneUnusedServices() {
    const safeServiceUUIDs = [
      hap.Service.CameraRTPStreamManagement.UUID,
      hap.Service.CameraRecordingManagement?.UUID,
      hap.Service.CameraOperatingMode?.UUID,
      hap.Service.DataStreamTransportManagement?.UUID,
      hap.Service.CameraCapabilities?.UUID,
      hap.Service.CameraMultiTierRTPStreamManagement?.UUID,
      hap.Service.CameraWebRTCStreamManagement?.UUID,
      hap.Service.CameraGlobalOperatingMode?.UUID,
      hap.Service.CameraSensorOperatingMode?.UUID,
      hap.Service.CameraBufferManagement?.UUID,
      hap.Service.CameraKeyManagement?.UUID,
      hap.Service.CameraClientCertificateManagement?.UUID,
      hap.Service.CameraMotionZones?.UUID,
      hap.Service.CameraPrivacyZones?.UUID,
      hap.Service.CameraAVCStreamManagement?.UUID,
      hap.Service.Microphone?.UUID,
      hap.Service.Speaker?.UUID,
    ].filter(Boolean)

    for (const service of [...this.accessory.services]) {
      if (
        !this.servicesInUse.includes(service) &&
        !safeServiceUUIDs.includes(service.UUID)
      ) {
        logInfo(
          'Pruning unused service',
          service.UUID,
          service.displayName || service.name,
          'from',
          this.device.name,
        )

        this.accessory.removeService(service)
      }
    }
  }
}
