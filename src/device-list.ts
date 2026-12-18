import { readFileSync } from 'fs'
import { join } from 'path'
import { writeFileAtomic } from './config.js'

/**
 * The Ring devices the plugin saw at its last start, kept in Homebridge's storage folder so the
 * settings page (a separate process, which has no Ring connection) can list them: the name next to
 * the ID that hideDeviceIds and motionForward take. Names and IDs only, nothing of the account.
 */
export const deviceListFileName = '.ring-secure-video-devices.json'

export interface ListedDevice {
  /** The ID shown in the log, and the one hideDeviceIds and motionForward take. */
  id: string
  name: string
  /** Ring's own type, such as sensor.motion or hub.redsky. */
  kind: string
  /** Not made available in HomeKit (hideDeviceIds, onlyDeviceTypes or a type the plugin leaves out). */
  hidden: boolean
  /** Reports motion, so motionForward can use it. */
  motion: boolean
}

export interface DeviceList {
  /** When the plugin last wrote it, as a date and time. */
  updated: string
  /** A location could not be set up at that start, so devices of it are missing. */
  partial: boolean
  devices: ListedDevice[]
}

const MAX_DEVICES = 500
const MAX_TEXT = 200

/** Best effort: the list is a convenience, so a failure to save it is never an error. */
export function writeDeviceList(storagePath: string, devices: ListedDevice[], partial = false): boolean {
  try {
    const list: DeviceList = { updated: new Date().toISOString(), partial, devices: devices.slice(0, MAX_DEVICES) }
    writeFileAtomic(join(storagePath, deviceListFileName), JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '')

/** The saved list, or undefined when there is none (yet) or it is not one. */
export function readDeviceList(storagePath: string): DeviceList | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(storagePath, deviceListFileName)).toString())
    if (!raw || typeof raw !== 'object') return undefined
    const { updated, partial, devices } = raw as { updated?: unknown; partial?: unknown; devices?: unknown }
    if (!Array.isArray(devices)) return undefined
    const list: ListedDevice[] = []
    for (const item of devices.slice(0, MAX_DEVICES) as unknown[]) {
      if (!item || typeof item !== 'object') continue
      const { id, name, kind, hidden, motion } = item as Record<string, unknown>,
        listedId = text(id)
      if (!listedId) continue
      list.push({
        id: listedId,
        name: text(name),
        kind: text(kind),
        hidden: hidden === true,
        motion: motion === true,
      })
    }
    return { updated: text(updated), partial: partial === true, devices: list }
  } catch {
    return undefined
  }
}
