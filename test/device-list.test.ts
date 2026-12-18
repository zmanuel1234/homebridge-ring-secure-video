// The device list the plugin saves for the settings page's Devices tab.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deviceListFileName, readDeviceList, writeDeviceList, type ListedDevice } from '../src/device-list.js'

const device = (n: number): ListedDevice => ({
  id: `id-${n}`,
  name: `Device ${n}`,
  kind: 'sensor.motion',
  hidden: false,
  motion: true,
})

function inFolder(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'rsv-list-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a saved list reads back; none saved is undefined', () =>
  inFolder((dir) => {
    assert.equal(readDeviceList(dir), undefined)
    assert.equal(writeDeviceList(dir, [device(1), { ...device(2), hidden: true, motion: false }]), true)
    const list = readDeviceList(dir)
    assert.equal(list?.partial, false)
    writeDeviceList(dir, [device(1)], true)
    assert.equal(readDeviceList(dir)?.partial, true)
    writeDeviceList(dir, [device(1), { ...device(2), hidden: true, motion: false }])
    assert.deepEqual(list?.devices, [device(1), { ...device(2), hidden: true, motion: false }])
    assert.ok(Date.parse(list?.updated ?? '') > 0)
  }))

test('a folder that cannot be written to is a quiet false, not an error', () =>
  assert.equal(writeDeviceList(join(tmpdir(), 'rsv-no-such-folder', 'deeper'), [device(1)]), false))

test('a damaged or odd file is read as nothing, or as what in it is usable', () =>
  inFolder((dir) => {
    const file = join(dir, deviceListFileName)
    for (const contents of ['', 'not json', 'null', '[]', '{"devices":"no"}', '{"updated":"x"}']) {
      writeFileSync(file, contents)
      assert.equal(readDeviceList(dir), undefined, contents)
    }
    writeFileSync(
      file,
      JSON.stringify({
        updated: 5,
        devices: [
          null,
          'text',
          { name: 'no id' },
          { id: 'a', name: 7, kind: ['x'], hidden: 'yes', motion: 1 },
          { id: 'b'.repeat(500), name: 'Long', kind: 'k', hidden: true, motion: true },
        ],
      }),
    )
    const list = readDeviceList(dir)
    assert.equal(list?.updated, '')
    assert.deepEqual(list?.devices[0], { id: 'a', name: '', kind: '', hidden: false, motion: false })
    assert.equal(list?.devices.length, 2)
    assert.equal(list?.devices[1].id.length, 200)
  }))

test('at most 500 devices are kept', () =>
  inFolder((dir) => {
    writeDeviceList(dir, Array.from({ length: 600 }, (_, i) => device(i)))
    assert.equal(readDeviceList(dir)?.devices.length, 500)
  }))
