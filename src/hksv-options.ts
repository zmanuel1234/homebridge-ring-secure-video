import type { RingPlatformConfig } from './config.js'
import type { FfmpegCapabilities } from './ffmpeg-capabilities.js'
import { normalizeMediaConfig, type HksvVideoCodec } from './media-config.js'

export type { HksvVideoCodec } from './media-config.js'

/** [width, height, frames per second], as HAP's recording options take them. */
export type Resolution = [number, number, number]

export function getHksvRecordingResolutions(config: RingPlatformConfig): Resolution[] {
  if (normalizeMediaConfig(config).profile === 'lowPower') {
    return [
      [1280, 720, 30],
      [640, 480, 30],
      [640, 360, 30],
      [320, 240, 15],
    ]
  }

  return [
    [1920, 1080, 30],
    [1280, 720, 30],
    [640, 480, 30],
    [320, 240, 15],
  ]
}

/** Only auto outside lowPower asks FFmpeg which encoders it has. */
export function hksvCodecNeedsCapabilities(config: RingPlatformConfig) {
  const media = normalizeMediaConfig(config)
  return media.recording.codec === 'auto' && media.profile !== 'lowPower'
}

export function selectHksvVideoCodec(
  configuredCodec: HksvVideoCodec | undefined,
  capabilities: FfmpegCapabilities | undefined,
  config: RingPlatformConfig,
): HksvVideoCodec {
  const media = normalizeMediaConfig(config)
  const codec = configuredCodec ?? media.recording.codec

  if (codec !== 'auto') {
    return codec
  }

  if (media.profile === 'lowPower') {
    return 'copy'
  }

  if (capabilities?.encoders.has('h264_v4l2m2m')) {
    return 'h264_v4l2m2m'
  }

  if (capabilities?.encoders.has('h264_videotoolbox')) {
    return 'h264_videotoolbox'
  }

  return 'libx264'
}

export type HevcVideoEncoder = 'copy' | 'hevc_v4l2m2m' | 'hevc_videotoolbox' | 'libx265'

/**
 * Picks the lowest-cost HEVC path for the modern HAP-NodeJS 2.4+ camera form:
 * pass through when Ring already sends HEVC, otherwise prefer a usable hardware encoder.
 */
export function selectHevcVideoEncoder(
  inputIsHevc: boolean,
  capabilities?: FfmpegCapabilities,
): HevcVideoEncoder {
  if (inputIsHevc) {
    return 'copy'
  }

  if (capabilities?.encoders.has('hevc_v4l2m2m')) {
    return 'hevc_v4l2m2m'
  }

  if (capabilities?.encoders.has('hevc_videotoolbox')) {
    return 'hevc_videotoolbox'
  }

  return 'libx265'
}
