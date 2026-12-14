import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { readFile } from 'node:fs/promises'
import { ReplaySubject, Subject } from 'rxjs'
import { RtpPacket } from 'werift'
import type { RingCamera } from 'ring-client-api'
import type { StreamingSession } from 'ring-client-api/streaming/streaming-session'
import { useLogger } from 'ring-client-api/util'
import { RingMediaIngress } from '../src/ring-media-ingress.js'
import { getRecordingFfmpegPath } from '../src/ffmpeg-capabilities.js'
import {
  hasSnapshotsFromStream,
  isJpeg,
  STREAM_SNAPSHOT_SKIP_FRAMES,
  streamSnapshotFfmpegOptions,
} from '../src/camera-source.js'
import { bareCameraSource, config, fake } from './helpers.js'

useLogger({ logInfo() {}, logError() {} })

// Ring Intercom Video has no Ring snapshot (Ring's snapshot API answers 404 for it, issue #156):
// its snapshots are frames taken from its Ring call.

const jpeg = (size = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size), Buffer.from([0xff, 0xd9])])

test('a JPEG is whole only with its start and end markers', () => {
  assert.equal(isJpeg(jpeg()), true)
  assert.equal(isJpeg(jpeg().subarray(0, 1500)), false, 'cut off')
  assert.equal(isJpeg(Buffer.alloc(0)), false)
  assert.equal(isJpeg(jpeg(10)), false, 'too small to be a frame')
})

test('only a camera that says so gets snapshots from its stream', () => {
  assert.equal(hasSnapshotsFromStream({ snapshotsFromStream: true }), true)
  assert.equal(hasSnapshotsFromStream({}), false)
})

/** A CameraSource for a camera with snapshots from its stream, its Ring call faked by `ingress`. */
function streamCamera(ingress: unknown, cached?: Buffer) {
  const source = bareCameraSource()
  Object.assign(source, {
    ringCamera: { name: 'Front Gate', isOffline: false, snapshotsFromStream: true, snapshotLifeTime: 55_000 },
    config: config(),
    mediaIngress: ingress,
    cachedSnapshot: cached,
    cachedSnapshotAt: cached ? Date.now() : 0,
  })
  return source as typeof source & {
    captureStreamSnapshot(reason: string, holdCallMs?: number): Promise<Buffer | undefined>
    getCurrentSnapshot(): Promise<Buffer> | Buffer | undefined
  }
}

test('before any frame, HomeKit gets a note saying when one will come; Ring is never asked', async () => {
  const source = streamCamera({})
  const shown = await source.getCurrentSnapshot()
  assert.ok(shown && isJpeg(shown))
  assert.deepEqual(shown, await readFile(new URL('../media/snapshot-after-ring.jpg', import.meta.url)))
})

/** A media ingress whose transcoder writes `output` and exits. */
function fakeIngress(output: Buffer, released: string[]) {
  const options: object[] = []
  return {
    options,
    ingress: {
      acquire: async (consumer: string) => ({
        createTranscoder: async (transcoderOptions: { stdoutCallback(data: Buffer): void }) => {
          options.push(transcoderOptions)
          transcoderOptions.stdoutCallback(output.subarray(0, 100))
          transcoderOptions.stdoutCallback(output.subarray(100))
          return { stop() {}, exited: Promise.resolve() }
        },
        release: () => released.push(consumer),
      }),
    },
  }
}

test('a frame from the call becomes the snapshot, and the call is released', async () => {
  const released: string[] = [],
    frame = jpeg(),
    { ingress, options } = fakeIngress(frame, released),
    source = streamCamera(ingress)
  assert.deepEqual(await source.captureStreamSnapshot('ring'), frame)
  assert.deepEqual(await source.getCurrentSnapshot(), frame)
  assert.deepEqual(released, ['snapshot (ring)'])
  assert.deepEqual(
    (options[0] as { video: unknown }).video,
    streamSnapshotFfmpegOptions().video,
    'FFmpeg makes one JPEG of the call',
  )
})

test('a call kept for a recording is released after the hold', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const released: string[] = [],
    source = streamCamera(fakeIngress(jpeg(), released).ingress)
  await source.captureStreamSnapshot('ring', 20_000)
  assert.deepEqual(released, [])
  t.mock.timers.tick(20_000)
  assert.deepEqual(released, ['snapshot (ring)'])
})

test('no frame keeps the last one, and concurrent requests share one capture', async () => {
  const released: string[] = [],
    old = jpeg(3000),
    source = streamCamera(fakeIngress(Buffer.from('not a jpeg'), released).ingress, old)
  const [a, b] = await Promise.all([source.captureStreamSnapshot('ring'), source.captureStreamSnapshot('live view')])
  assert.equal(a, undefined)
  assert.equal(b, undefined)
  assert.equal(released.length, 1, 'one capture for both')
  assert.deepEqual(await source.getCurrentSnapshot(), old)
})

test('a call that fails gives no frame and no error', async () => {
  const source = streamCamera({
    acquire: () => Promise.reject(new Error('Ring call failed')),
  })
  assert.equal(await source.captureStreamSnapshot('ring'), undefined)
})

test('end to end: H.264 RTP from a Ring call becomes one JPEG through the media ingress and FFmpeg', async (t) => {
  // An RTP H.264 stream as Ring sends one: FFmpeg encodes a test pattern to RTP on a local port,
  // and its packets are given to the media ingress as the Ring call's video
  const receiver = createSocket('udp4')
  await new Promise<void>((resolve) => receiver.bind(0, '127.0.0.1', resolve))
  const port = receiver.address().port
  const onVideoRtp = new Subject<RtpPacket>(),
    onCallEnded = new ReplaySubject<void>(1),
    onCallAnswered = new ReplaySubject<string>(1)
  receiver.on('message', (message) => {
    try {
      onVideoRtp.next(RtpPacket.deSerialize(message))
    } catch {
      // not RTP
    }
  })
  onCallAnswered.next(
    [
      'v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=Ring',
      'm=video 0 RTP/AVP 99', 'c=IN IP4 127.0.0.1',
      'a=rtpmap:99 H264/90000', 'a=fmtp:99 packetization-mode=1', '',
    ].join('\n'),
  )
  const session = fake<StreamingSession>({
    connection: { onCallAnswered },
    onCallEnded,
    onAudioRtp: new Subject(),
    onVideoRtp,
    isUsingOpus: Promise.resolve(false),
    requestKeyFrame() {},
    stop: () => onCallEnded.next(),
  })
  const ingress = new RingMediaIngress(fake<RingCamera>({ name: 'Front Gate', startLiveCall: async () => session }), 0)
  const sender = spawn(getRecordingFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-re',
    '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=25', '-t', '8',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-profile:v', 'baseline', '-g', '10',
    '-x264-params', 'repeat-headers=1', '-an',
    '-f', 'rtp', '-payload_type', '99', `rtp://127.0.0.1:${port}`,
  ], { stdio: 'ignore' })
  t.after(() => {
    sender.kill('SIGKILL')
    receiver.close()
    ingress.shutdown()
  })

  const source = streamCamera(ingress)
  const frame = await source.captureStreamSnapshot('ring')
  assert.ok(frame && isJpeg(frame), 'one whole JPEG')
  assert.deepEqual(await source.getCurrentSnapshot(), frame)
  assert.ok(STREAM_SNAPSHOT_SKIP_FRAMES > 0)
})
