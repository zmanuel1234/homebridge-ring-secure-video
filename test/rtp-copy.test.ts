import assert from 'node:assert/strict'
import test from 'node:test'
import { RtpHeader, RtpPacket } from 'werift'
import { clonePacket, serializePacket } from '../src/ring-media-ingress.js'

function packet(payload = 'video') {
  return new RtpPacket(
    new RtpHeader({ payloadType: 99, sequenceNumber: 7, timestamp: 1234, ssrc: 42 }),
    Buffer.from(payload),
  )
}

test('a Ring RTP packet is copied, so a consumer changing it leaves the original alone', () => {
  const original = packet(),
    copy = clonePacket(original)
  assert.ok(copy)
  copy.header.ssrc = 1
  assert.equal(original.header.ssrc, 42)
  assert.deepEqual(copy.payload, original.payload)
})

test("a packet werift can't write is dropped instead of throwing (werift 0.29 checks padding)", () => {
  const bad = packet()
  bad.header.padding = true
  bad.header.paddingSize = 0
  assert.equal(serializePacket(bad), undefined)
  assert.equal(clonePacket(bad), undefined)
})
