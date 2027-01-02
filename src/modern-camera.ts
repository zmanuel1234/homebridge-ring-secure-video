import type {
  CameraCapabilitiesOptions,
  CameraVideoTier,
  MultiTierStreamingDelegate,
  TalkbackSink,
  Talker,
  TierStream,
} from '@homebridge/hap-nodejs'
import type { HAP } from 'homebridge'
import { normalizeMediaConfig, type CameraArchitecture } from './media-config.js'
import type { RingPlatformConfig } from './config.js'
import type { HevcVideoEncoder } from './hksv-options.js'

/** Minimum @homebridge/hap-nodejs version supporting cameraCapabilities and replaceController. */
export const MIN_MODERN_HAP_VERSION = '2.4.0'

/** Default session limit per sensor for modern multi-tier cameras (Apple's minimum is 5). */
export const DEFAULT_MODERN_MAX_SESSIONS = 5

/** Parses a semver prefix (e.g. "2.4.0" or "2.4.0-beta.1") into [major, minor, patch]. */
function parseSemver(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Returns true when `version` is greater than or equal to `minimum`. */
export function isVersionAtLeast(version: string, minimum: string): boolean {
  const a = parseSemver(version)
  const b = parseSemver(minimum)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return true
}

/**
 * Checks whether the running HAP-NodeJS library exposes the modern HKSV3
 * `cameraCapabilities` API introduced in 2.4.0.
 */
export function isHapModernCameraSupported(
  hapInstance: Partial<Pick<HAP, 'HAPLibraryVersion' | 'CameraSensorIntent' | 'CameraVideoQuality' | 'onCameraProblem'>> | undefined,
): boolean {
  if (!hapInstance) return false
  if (typeof hapInstance.HAPLibraryVersion !== 'function') return false
  if (!isVersionAtLeast(hapInstance.HAPLibraryVersion(), MIN_MODERN_HAP_VERSION)) return false
  return Boolean(
    hapInstance.CameraSensorIntent &&
    hapInstance.CameraVideoQuality &&
    typeof hapInstance.onCameraProblem === 'function',
  )
}

/** Resolves the configured camera architecture, defaulting to `legacy`. */
export function getConfiguredCameraArchitecture(config: RingPlatformConfig): CameraArchitecture {
  return normalizeMediaConfig(config).architecture
}

/**
 * How many concurrent local sessions a modern camera advertises per sensor.
 * Modern mode shares one tier stream across all viewers, so the default is
 * Apple's minimum (5); an explicit `hksvLiveViewers` (1–10) overrides it.
 */
export function getModernMaxSessions(
  config: Pick<RingPlatformConfig, 'hksvLiveViewers'>,
  hksvEnabled: boolean,
): number {
  const viewers = config.hksvLiveViewers
  if (hksvEnabled && typeof viewers === 'number' && Number.isInteger(viewers) && viewers >= 1 && viewers <= 10) {
    return viewers
  }
  return DEFAULT_MODERN_MAX_SESSIONS
}

/**
 * Builds on-demand multi-tier video definitions matching Apple's HKSV3 bitrate
 * ceilings (<= 1800 kbps 1080p, <= 800 kbps 720p, <= 190 kbps 360p for Watch),
 * with <= 10% gap between average and peak bitrate.
 *
 * All tiers stay on-demand (`keepRunning: false`, no continuous prebuffer) so
 * Ring cloud calls are never held open continuously.
 */
export function buildModernVideoTiers(
  config: RingPlatformConfig,
  enableRecording: boolean,
  qualityEnum: Pick<HAP['CameraVideoQuality'], 'HIGH' | 'MEDIUM' | 'LOW'>,
): CameraVideoTier[] {
  const profile = normalizeMediaConfig(config).profile

  if (profile === 'lowPower') {
    return [
      {
        id: 1,
        width: 960,
        height: 540,
        frameRate: 20,
        bitrate: 600,
        peakBitrate: 660,
        quality: qualityEnum.MEDIUM,
        use: enableRecording ? 'both' : 'view',
      },
    ]
  }

  return [
    {
      id: 1,
      width: 1920,
      height: 1080,
      frameRate: 30,
      bitrate: 1620,
      peakBitrate: 1800,
      quality: qualityEnum.HIGH,
      use: enableRecording ? 'both' : 'view',
    },
    {
      id: 2,
      width: 1280,
      height: 720,
      frameRate: 30,
      bitrate: 720,
      peakBitrate: 800,
      quality: qualityEnum.MEDIUM,
      use: enableRecording && profile === 'quality' ? 'both' : 'view',
    },
    {
      id: 3,
      width: 640,
      height: 360,
      frameRate: 15,
      bitrate: 175,
      peakBitrate: 190,
      quality: qualityEnum.LOW,
      use: 'view',
    },
  ]
}

/**
 * Checks whether the answered Ring SDP negotiates HEVC (H.265) in its `m=video`
 * media section, allowing zero-transcode video passthrough for modern cameras.
 */
export function sdpHasHevcVideo(sdp: string | undefined): boolean {
  if (!sdp) return false
  const sections = sdp.split(/\r?\nm=/)
  for (const section of sections.slice(1)) {
    if (!section.startsWith('video ')) continue
    if (/^a=rtpmap:\d+\s+(?:H265|HEVC)\//im.test(section)) {
      return true
    }
  }
  return false
}

export interface ModernTierFfmpegOptions {
  tier: Pick<TierStream['tier'], 'width' | 'height' | 'frameRate' | 'bitrate' | 'peakBitrate'>
  videoEncoder: HevcVideoEncoder
  includeAudio: boolean
  audioIsOpus: boolean
  audioBitrateKbps?: number
}

/**
 * Builds FFmpeg arguments for a modern HKSV3 tier stream:
 * fragmented MP4 with `empty_moov+default_base_moof`, one-frame `-frag_duration`,
 * `-write_prft wallclock`, HEVC (`hvc1`/`hev1`) video, and 48 kHz mono Opus audio.
 *
 * Intentionally avoids `frag_every_frame` (which breaks Opus timestamps in HAP-NodeJS 2.4).
 */
export function buildModernTierFfmpegArgs(options: ModernTierFfmpegOptions): {
  input: string[]
  video: string[]
  audio: string[]
  output: string[]
} {
  const { tier, videoEncoder, includeAudio, audioIsOpus } = options
  const audioBitrateBps = (options.audioBitrateKbps ?? 24) * 1000
  const frameDurationUs = Math.max(1, Math.round(1_000_000 / Math.max(1, tier.frameRate)))
  const scaleFilter = `fps=${tier.frameRate},scale=${tier.width}:${tier.height}:force_original_aspect_ratio=decrease:force_divisible_by=2`
  const keyframeInterval = Math.max(1, Math.round(tier.frameRate))
  // Generous local UDP receive buffer prevents FFmpeg from dropping Ring RTP packets
  // during brief software HEVC encoding spikes (which otherwise smear I-frames vertically).
  const input = ['-buffer_size', '2097152', '-max_delay', '500000']

  let video: string[]
  if (videoEncoder === 'copy') {
    video = ['-map', '0:v:0', '-c:v', 'copy']
  } else if (videoEncoder === 'hevc_videotoolbox') {
    video = [
      '-map', '0:v:0',
      '-vf', scaleFilter,
      '-c:v', 'hevc_videotoolbox',
      '-realtime', '1',
      '-allow_sw', '1',
      '-pix_fmt', 'yuv420p',
      '-b:v', `${tier.bitrate}k`,
      '-maxrate', `${tier.peakBitrate}k`,
      '-bufsize', `${tier.peakBitrate}k`,
      '-g', `${keyframeInterval}`,
      '-tag:v', 'hvc1',
    ]
  } else if (videoEncoder === 'hevc_v4l2m2m') {
    video = [
      '-map', '0:v:0',
      '-vf', scaleFilter,
      '-c:v', 'hevc_v4l2m2m',
      '-pix_fmt', 'yuv420p',
      '-b:v', `${tier.bitrate}k`,
      '-maxrate', `${tier.peakBitrate}k`,
      '-bufsize', `${tier.peakBitrate}k`,
      '-g', `${keyframeInterval}`,
      '-tag:v', 'hvc1',
    ]
  } else {
    video = [
      '-map', '0:v:0',
      '-vf', scaleFilter,
      '-c:v', 'libx265',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-forced-idr', '1',
      '-pix_fmt', 'yuv420p',
      '-x265-params', `keyint=${keyframeInterval}:min-keyint=${keyframeInterval}:scenecut=0:bframes=0:ref=1:rc-lookahead=0:me=dia:subme=0:log-level=error`,
      '-b:v', `${tier.bitrate}k`,
      '-maxrate', `${tier.peakBitrate}k`,
      '-bufsize', `${tier.peakBitrate}k`,
      '-tag:v', 'hvc1',
    ]
  }

  const audio = !includeAudio
    ? ['-an']
    : audioIsOpus
      ? ['-map', '0:a:0?', '-c:a', 'copy']
      : [
          '-map', '0:a:0?',
          '-c:a', 'libopus',
          '-application', 'lowdelay',
          '-frame_duration', '20',
          '-ar', '48000',
          '-ac', '1',
          '-b:a', `${audioBitrateBps}`,
        ]

  const output = [
    '-f', 'mp4',
    '-movflags', 'empty_moov+default_base_moof',
    '-frag_duration', `${frameDurationUs}`,
    '-write_prft', 'wallclock',
    'pipe:1',
  ]

  return { input, video, audio, output }
}

export interface ModernCapabilitiesBuilderOptions {
  sensorUUID: string
  config: RingPlatformConfig
  enableRecording: boolean
  hapInstance: HAP
  delegate: MultiTierStreamingDelegate
  snapshot: CameraCapabilitiesOptions['snapshot']
}

/** Builds the `cameraCapabilities` block for a single-sensor Ring camera. */
export function buildModernCameraCapabilities(
  options: ModernCapabilitiesBuilderOptions,
): CameraCapabilitiesOptions {
  const { sensorUUID, config, enableRecording, hapInstance, delegate, snapshot } = options
  const tiers = buildModernVideoTiers(config, enableRecording, hapInstance.CameraVideoQuality)
  const topTier = tiers[0]

  return {
    snapshot,
    streaming: {
      delegate,
      maxSessions: getModernMaxSessions(config, enableRecording),
    },
    recording: enableRecording ? {} : false,
    videoSensors: [
      {
        uuid: sensorUUID,
        dimensions: { width: topTier.width, height: topTier.height },
        intent: hapInstance.CameraSensorIntent.MAIN,
        tiers,
        audio: {
          bitrate: 24,
          packetTime: 20,
          channels: 1,
          source: 'tier',
        },
      },
    ],
  }
}

/**
 * Checks whether a camera form change can be safely applied through
 * `accessory.replaceController()`. Changing between legacy and modern forms or
 * toggling recording on/off requires a Homebridge restart per HAP-NodeJS 2.4.
 */
export function canReplaceCameraController(
  current: { architecture: CameraArchitecture; recordingEnabled: boolean },
  next: { architecture: CameraArchitecture; recordingEnabled: boolean },
): boolean {
  return (
    current.architecture === next.architecture &&
    current.recordingEnabled === next.recordingEnabled
  )
}

export type { MultiTierStreamingDelegate, TalkbackSink, Talker, TierStream }
