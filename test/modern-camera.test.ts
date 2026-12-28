import assert from 'node:assert/strict'
import test from 'node:test'
import * as hapNodejs from '@homebridge/hap-nodejs'
import { setHap } from '../src/hap.js'
import {
  buildModernCameraCapabilities,
  buildModernTierFfmpegArgs,
  buildModernVideoTiers,
  canReplaceCameraController,
  DEFAULT_MODERN_MAX_SESSIONS,
  getConfiguredCameraArchitecture,
  getModernMaxSessions,
  isHapModernCameraSupported,
  isVersionAtLeast,
  sdpHasHevcVideo,
} from '../src/modern-camera.js'
import { Camera } from '../src/camera.js'
import { CameraSource } from '../src/camera-source.js'
import { selectHevcVideoEncoder } from '../src/hksv-options.js'
import { getUsableEncoders } from '../src/ffmpeg-capabilities.js'
import { config, fake, internals, platformAccessory, ringCamera } from './helpers.js'
import { Subject } from 'rxjs'
import type { TierStream } from '@homebridge/hap-nodejs'

setHap(hapNodejs)

test('isVersionAtLeast compares semver strings including prereleases', () => {
  assert.equal(isVersionAtLeast('2.4.0', '2.4.0'), true)
  assert.equal(isVersionAtLeast('2.4.1', '2.4.0'), true)
  assert.equal(isVersionAtLeast('2.5.0', '2.4.0'), true)
  assert.equal(isVersionAtLeast('3.0.0', '2.4.0'), true)
  assert.equal(isVersionAtLeast('2.4.0-beta.1', '2.4.0'), true)
  assert.equal(isVersionAtLeast('2.3.1', '2.4.0'), false)
  assert.equal(isVersionAtLeast('1.9.9', '2.4.0'), false)
  assert.equal(isVersionAtLeast('invalid', '2.4.0'), false)
})

test('isHapModernCameraSupported detects HAP-NodeJS 2.4+ APIs', () => {
  assert.equal(isHapModernCameraSupported(hapNodejs), true)
  assert.equal(
    isHapModernCameraSupported({
      HAPLibraryVersion: () => '2.3.1',
      CameraSensorIntent: hapNodejs.CameraSensorIntent,
      CameraVideoQuality: hapNodejs.CameraVideoQuality,
      onCameraProblem: hapNodejs.onCameraProblem,
    }),
    false,
  )
  assert.equal(isHapModernCameraSupported(undefined), false)
})

test('camera architecture defaults to legacy and accepts modern', () => {
  assert.equal(getConfiguredCameraArchitecture(config({})), 'legacy')
  assert.equal(getConfiguredCameraArchitecture(config({ media: { architecture: 'legacy' } })), 'legacy')
  assert.equal(getConfiguredCameraArchitecture(config({ media: { architecture: 'modern' } })), 'modern')
})

test('getModernMaxSessions defaults to Apple minimum 5 and respects hksvLiveViewers', () => {
  assert.equal(getModernMaxSessions({}, true), DEFAULT_MODERN_MAX_SESSIONS)
  assert.equal(getModernMaxSessions({ hksvLiveViewers: 3 }, true), 3)
  assert.equal(getModernMaxSessions({ hksvLiveViewers: 10 }, true), 10)
  assert.equal(getModernMaxSessions({ hksvLiveViewers: 3 }, false), DEFAULT_MODERN_MAX_SESSIONS)
})

test('buildModernVideoTiers keeps all tiers on-demand and within Apple bitrate ceilings', () => {
  const adaptive = buildModernVideoTiers(config({}), true, hapNodejs.CameraVideoQuality)
  assert.equal(adaptive.length, 3)
  assert.deepEqual(
    adaptive.map((t) => [t.id, t.width, t.height, t.frameRate, t.bitrate, t.peakBitrate, t.use]),
    [
      [1, 1920, 1080, 30, 1620, 1800, 'both'],
      [2, 1280, 720, 30, 720, 800, 'view'],
      [3, 640, 360, 15, 175, 190, 'view'],
    ],
  )
  for (const tier of adaptive) {
    assert.ok(!tier.keepRunning, 'Ring cloud calls must not stay open continuously')
    assert.ok(tier.peakBitrate !== undefined && (tier.peakBitrate - tier.bitrate) / tier.peakBitrate <= 0.1)
  }
  assert.ok(adaptive[2].peakBitrate! <= 190, 'lowest tier stays playable on Apple Watch')

  const quality = buildModernVideoTiers(config({ media: { profile: 'quality' } }), true, hapNodejs.CameraVideoQuality)
  assert.equal(quality[0].use, 'both')
  assert.equal(quality[1].use, 'both')
  assert.equal(quality[2].use, 'view')

  const lowPower = buildModernVideoTiers(config({ media: { profile: 'lowPower' } }), true, hapNodejs.CameraVideoQuality)
  assert.equal(lowPower.length, 1)
  assert.equal(lowPower[0].width, 960)
  assert.equal(lowPower[0].frameRate, 20)
  assert.equal(lowPower[0].use, 'both')

  const viewOnly = buildModernVideoTiers(config({}), false, hapNodejs.CameraVideoQuality)
  assert.ok(viewOnly.every((t) => t.use === 'view'))
})

test('sdpHasHevcVideo distinguishes HEVC and H.264 video sections', () => {
  const hevcSdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=rtpmap:111 opus/48000/2',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=rtpmap:96 H265/90000',
  ].join('\r\n')
  const h264Sdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=rtpmap:111 opus/48000/2',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=rtpmap:96 H264/90000',
  ].join('\r\n')
  assert.equal(sdpHasHevcVideo(hevcSdp), true)
  assert.equal(sdpHasHevcVideo(h264Sdp), false)
  assert.equal(sdpHasHevcVideo(undefined), false)
})

test('HEVC encoder selection prefers copy, then platform hardware encoder, then libx265', () => {
  const listed = new Set(['libx265', 'hevc_v4l2m2m', 'hevc_videotoolbox', 'libopus'])
  assert.equal(selectHevcVideoEncoder(true, { encoders: listed }), 'copy')
  assert.equal(selectHevcVideoEncoder(false, { encoders: getUsableEncoders(listed, 'darwin', []) }), 'hevc_videotoolbox')
  assert.equal(selectHevcVideoEncoder(false, { encoders: getUsableEncoders(listed, 'linux', ['bcm2835-codec-encode']) }), 'hevc_v4l2m2m')
  assert.equal(selectHevcVideoEncoder(false, { encoders: getUsableEncoders(listed, 'linux', []) }), 'libx265')
})

test('buildModernTierFfmpegArgs uses default_base_moof, wallclock prft, HEVC, and Opus', () => {
  const copy = buildModernTierFfmpegArgs({
    tier: { width: 1920, height: 1080, frameRate: 30, bitrate: 1620, peakBitrate: 1800 },
    videoEncoder: 'copy',
    includeAudio: true,
    audioIsOpus: true,
  })
  assert.deepEqual(copy.video, ['-map', '0:v:0', '-c:v', 'copy'])
  assert.deepEqual(copy.audio, ['-map', '0:a:0?', '-c:a', 'copy'])
  assert.deepEqual(copy.output, [
    '-f', 'mp4',
    '-movflags', 'empty_moov+default_base_moof',
    '-frag_duration', '33333',
    '-write_prft', 'wallclock',
    'pipe:1',
  ])
  assert.equal(copy.output.join(' ').includes('frag_every_frame'), false)

  const transcode = buildModernTierFfmpegArgs({
    tier: { width: 640, height: 360, frameRate: 15, bitrate: 175, peakBitrate: 190 },
    videoEncoder: 'libx265',
    includeAudio: true,
    audioIsOpus: false,
  })
  assert.ok(transcode.video.includes('libx265'))
  assert.ok(transcode.video.includes('hvc1'))
  assert.ok(transcode.audio.includes('libopus'))
  assert.ok(transcode.audio.includes('48000'))
  assert.ok(transcode.output.includes('66667'))

  const noAudio = buildModernTierFfmpegArgs({
    tier: { width: 1280, height: 720, frameRate: 30, bitrate: 720, peakBitrate: 800 },
    videoEncoder: 'hevc_videotoolbox',
    includeAudio: false,
    audioIsOpus: false,
  })
  assert.ok(noAudio.video.includes('hevc_videotoolbox'))
  assert.deepEqual(noAudio.audio, ['-an'])
})

test('buildModernCameraCapabilities constructs a valid HAP-NodeJS 2.4 CameraController', () => {
  const sensorUUID = hapNodejs.uuid.generate('test-sensor-1')
  const capabilities = buildModernCameraCapabilities({
    sensorUUID,
    config: config({ media: { architecture: 'modern' } }),
    enableRecording: true,
    hapInstance: hapNodejs,
    delegate: { tierDemandStarted: () => {} },
    snapshot: async () => Buffer.alloc(1),
  })
  const controller = new hapNodejs.CameraController({
    cameraCapabilities: capabilities,
    sensors: { motion: true },
  })
  const accessory = new hapNodejs.Accessory('Modern Cap Cam', hapNodejs.uuid.generate('modern-cap-cam-1'))
  accessory.configureController(controller)
  assert.ok(controller.motionService)
  assert.equal(controller.streamManagements.length, 0, 'modern camera publishes multi-tier services instead of legacy stream managements')
  assert.equal(controller.recordingManagement?.options, undefined)
  controller.updateMotionDetected(true)
  assert.equal(controller.motionService.getCharacteristic(hapNodejs.Characteristic.MotionDetected).value, true)
  controller.updateMotionDetected(false)
  assert.equal(controller.motionService.getCharacteristic(hapNodejs.Characteristic.MotionDetected).value, false)
})

test('canReplaceCameraController rejects architecture and recording toggles', () => {
  assert.equal(
    canReplaceCameraController(
      { architecture: 'modern', recordingEnabled: true },
      { architecture: 'modern', recordingEnabled: true },
    ),
    true,
  )
  assert.equal(
    canReplaceCameraController(
      { architecture: 'legacy', recordingEnabled: true },
      { architecture: 'modern', recordingEnabled: true },
    ),
    false,
  )
  assert.equal(
    canReplaceCameraController(
      { architecture: 'modern', recordingEnabled: true },
      { architecture: 'modern', recordingEnabled: false },
    ),
    false,
  )
})

test('Camera constructs in modern mode with CameraCapabilities and supports replaceController', (t) => {
  const device = ringCamera(
    { id: 42, device_id: 'dev42', description: 'Modern Cam', kind: 'doorbell_scallop', settings: {} },
    true,
  )
  const hapAccessory = new hapNodejs.Accessory('Modern Cam', hapNodejs.uuid.generate('modern-cam-42'))
  const accessory = platformAccessory(hapAccessory, 'Modern Cam')
  Object.assign(accessory, {
    replaceController: hapAccessory.replaceController.bind(hapAccessory),
  })

  const camera = new Camera(
    device,
    accessory,
    config({
      platform: 'Ring Secure Video',
      enableCameraMotionHistory: false,
      disableLogs: true,
      media: { architecture: 'modern', profile: 'adaptive' },
    }),
  )
  t.after(() => {
    device.disconnect()
  })

  camera.initBase()

  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraCapabilities))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraMultiTierRTPStreamManagement))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraWebRTCStreamManagement))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraGlobalOperatingMode))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraBufferManagement))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraKeyManagement))
  assert.ok(hapAccessory.getService(hapNodejs.Service.CameraClientCertificateManagement))
  assert.ok(hapAccessory.getService(hapNodejs.Service.Microphone))
  assert.ok(hapAccessory.getService(hapNodejs.Service.Speaker))
  assert.ok(hapAccessory.getService(hapNodejs.Service.MotionSensor))
  assert.equal(
    hapAccessory.services.filter((s) => s.UUID === hapNodejs.Service.MotionSensor.UUID).length,
    1,
    'exactly one motion sensor service is published',
  )

  assert.equal(
    camera.replaceConfiguration(
      config({
        platform: 'Ring Secure Video',
        enableCameraMotionHistory: false,
        disableLogs: true,
        media: { architecture: 'modern', profile: 'lowPower' },
      }),
    ),
    true,
  )
  assert.equal(
    camera.replaceConfiguration(
      config({
        platform: 'Ring Secure Video',
        enableCameraMotionHistory: false,
        disableLogs: true,
        media: { architecture: 'legacy', profile: 'adaptive' },
      }),
    ),
    false,
    'form switch is left to a restart',
  )
  assert.equal(
    camera.replaceConfiguration(
      config({
        platform: 'Ring Secure Video',
        enableCameraMotionHistory: false,
        disableLogs: true,
        enableHksv: false,
        media: { architecture: 'modern', profile: 'lowPower' },
      }),
    ),
    false,
    'recording toggle is left to a restart',
  )
})

test('Camera falls back to legacy mode when modern recording has hideCameraMotionSensor enabled', (t) => {
  const device = ringCamera(
    { id: 43, device_id: 'dev43', description: 'Hidden Motion Cam', kind: 'doorbell_scallop', settings: {} },
    true,
  )
  const source = new CameraSource(
    device,
    config({
      hideCameraMotionSensor: true,
      media: { architecture: 'modern' },
    }),
    hapNodejs.uuid.generate('hidden-motion-cam-43'),
  )
  t.after(() => {
    source.shutdown()
    device.disconnect()
  })

  assert.equal(source.architecture, 'legacy')
  assert.equal(source.isModern, false)
})

test('Camera reports replaceConfiguration false when accessory lacks replaceController', (t) => {
  const device = ringCamera(
    { id: 44, device_id: 'dev44', description: 'Old HB Cam', kind: 'doorbell_scallop', settings: {} },
    true,
  )
  const hapAccessory = new hapNodejs.Accessory('Old HB Cam', hapNodejs.uuid.generate('old-hb-cam-44'))
  const accessory = platformAccessory(hapAccessory, 'Old HB Cam')
  const camera = new Camera(
    device,
    accessory,
    config({
      platform: 'Ring Secure Video',
      enableCameraMotionHistory: false,
      disableLogs: true,
      media: { architecture: 'modern' },
    }),
  )
  t.after(() => {
    device.disconnect()
  })

  assert.equal(
    camera.replaceConfiguration(fake({ media: { architecture: 'modern', profile: 'lowPower' } })),
    false,
  )
})

test('startModernTierDemand settles immediately when Ring call ends during startup', async () => {
  const onCallEnded = new Subject<void>()
  const defers: Array<() => unknown> = []
  let failedReason: string | undefined
  let released = false

  const source = Object.create(CameraSource.prototype) as Record<string, unknown>
  source.ringCamera = { name: 'Slow Cam' }
  source.shuttingDown = false
  source.mediaIngress = {
    acquire: async () => ({
      session: {
        onCallEnded,
        // Never resolves on its own; must abort when Ring call ends.
        isUsingOpus: new Promise<boolean>(() => {}),
      },
      getSdp: (signal: AbortSignal) =>
        new Promise<string | undefined>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        }),
      release: () => {
        released = true
      },
    }),
  }

  const stream = fake<TierStream>({
    tier: { id: 1, width: 960, height: 540, frameRate: 20, bitrate: 600, peakBitrate: 660, quality: hapNodejs.CameraVideoQuality.MEDIUM, use: 'both', keepRunning: false, recordOnDemand: false, sensorUUID: '00000000-0000-0000-0000-000000000001', sound: true },
    reason: 'view',
    defer: (fn: () => unknown) => defers.push(fn),
    fail: (reason: string) => {
      failedReason = reason
      while (defers.length) defers.pop()!()
    },
    write: () => {},
  })

  const controller = new AbortController()
  const demand = internals<{ startModernTierDemand(s: TierStream, sig: AbortSignal): Promise<void> }>(source)
    .startModernTierDemand(stream, controller.signal)

  await new Promise((resolve) => setImmediate(resolve))
  onCallEnded.next()

  await demand
  assert.equal(failedReason, 'Ring call ended')
  assert.equal(released, true)
})
