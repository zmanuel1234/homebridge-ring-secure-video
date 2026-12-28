import type { ChildProcess } from 'node:child_process'
import type { RingCamera } from 'ring-client-api'
import { hap } from './hap.js'
import type { RingPlatformConfig } from './config.js'
import type { SrtpOptions } from '@homebridge/camera-utils'
import {
  generateSrtpOptions,
  ReturnAudioTranscoder,
  RtpSplitter,
} from '@homebridge/camera-utils'
import type { CameraControllerLegacyOptions } from '@homebridge/hap-nodejs'
import type {
  CameraController,
  CameraRecordingConfiguration,
  HDSProtocolSpecificErrorReason,
  CameraRecordingDelegate,
  CameraStreamingDelegate,
  RecordingPacket,
  PrepareStreamCallback,
  PrepareStreamRequest,
  SnapshotRequest,
  SnapshotRequestCallback,
  StartStreamRequest,
  StreamingRequest,
  StreamRequestCallback,
} from 'homebridge'
import {
  AudioStreamingCodecType,
  AudioStreamingSamplerate,
  H264Level,
  H264Profile,
  SRTPCryptoSuites,
} from 'homebridge'
import { logDebug, logError, logInfo } from 'ring-client-api/util'
import { debounceTime, delay, take } from 'rxjs/operators'
import { interval, merge, of, Subject, Subscription } from 'rxjs'
import { readFile } from 'fs'
import { promisify } from 'util'
import { getFfmpegPath } from 'ring-client-api/ffmpeg'
import {
  RtcpSenderInfo,
  RtcpSrPacket,
  RtpPacket,
  SrtpSession,
  SrtcpSession,
} from 'werift'
import type { StreamingSession } from 'ring-client-api/streaming/streaming-session'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FragmentedMp4Parser } from './fragmented-mp4-parser.js'
import { toError } from './errors.js'
import {
  getFfmpegCapabilities,
  type FfmpegCapabilities,
} from './ffmpeg-capabilities.js'
import {
  getHksvRecordingResolutions,
  hksvCodecNeedsCapabilities,
  selectHevcVideoEncoder,
  selectHksvVideoCodec,
} from './hksv-options.js'
import { hksvRecordingQueue } from './hksv-work-queue.js'
import {
  RingMediaIngress,
  type IngressTranscoder,
  type MediaIngressLease,
} from './ring-media-ingress.js'
import { normalizeMediaConfig, type CameraArchitecture } from './media-config.js'
import {
  buildModernCameraCapabilities,
  buildModernTierFfmpegArgs,
  getConfiguredCameraArchitecture,
  isHapModernCameraSupported,
  sdpHasHevcVideo,
  type MultiTierStreamingDelegate,
  type TalkbackSink,
  type Talker,
  type TierStream,
} from './modern-camera.js'

// The package's media folder, next to dist/. fileURLToPath, not URL.pathname, which keeps %20
// for a space and gives /C:/... on Windows.
const mediaDirectory = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', 'media'),
  readFileAsync = promisify(readFile),
  cameraOfflinePath = path.join(mediaDirectory, 'camera-offline.jpg'),
  snapshotsBlockedPath = path.join(mediaDirectory, 'snapshots-blocked.jpg'),
  noStreamSnapshotYetPath = path.join(mediaDirectory, 'snapshot-after-ring.jpg'),
  noFrameOfThisRingPath = path.join(mediaDirectory, 'snapshot-rang.jpg')

/**
 * After a ring, how long only a frame taken since the ring may be shown: HomeKit builds the
 * ring's notification in that time, and an earlier visitor's frame must not look like this one.
 */
export const RING_FRAME_ONLY_MS = 60_000

/**
 * A camera Ring has no snapshot for (Ring Intercom Video: Ring's snapshot API answers 404 for it,
 * and its Visitor Snapshot needs a Ring subscription). Its snapshots are frames taken from its
 * Ring call instead: on a ring, and during live views.
 */
export function hasSnapshotsFromStream(camera: object) {
  return (camera as { snapshotsFromStream?: boolean }).snapshotsFromStream === true
}

/** Decoded frames skipped before the one kept, so the call's first (often dark) frames aren't. */
export const STREAM_SNAPSHOT_SKIP_FRAMES = 12

/** How long a frame may take: the Ring call, a key frame and the skipped frames. */
export const STREAM_SNAPSHOT_TIMEOUT_MS = 15_000

/** FFmpeg arguments that turn a Ring call's video into one JPEG on stdout. */
export function streamSnapshotFfmpegOptions() {
  return {
    audio: ['-an'],
    video: [
      '-vf', `select=gte(n\\,${STREAM_SNAPSHOT_SKIP_FRAMES})`,
      '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '3',
    ],
    output: ['-f', 'image2pipe', 'pipe:1'],
  }
}

/** Whether `data` is a whole JPEG (start and end markers), not an empty or cut-off one. */
export function isJpeg(data: Buffer) {
  return (
    data.length > 1000 &&
    data[0] === 0xff && data[1] === 0xd8 &&
    data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9
  )
}

function getDurationSeconds(start: number) {
  return (Date.now() - start) / 1000
}

function getSessionConfig(srtpOptions: SrtpOptions) {
  return {
    keys: {
      localMasterKey: srtpOptions.srtpKey,
      localMasterSalt: srtpOptions.srtpSalt,
      remoteMasterKey: srtpOptions.srtpKey,
      remoteMasterSalt: srtpOptions.srtpSalt,
    },
    profile: 1,
  }
}

function getIntegerConfigValue(
  value: number | undefined,
  defaultValue: number,
  min: number,
  max: number,
) {
  if (!Number.isFinite(value)) {
    return defaultValue
  }

  return Math.min(Math.max(Math.round(value!), min), max)
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === 'AbortError'
}

function getRecordingAbortError() {
  const error = new Error('HKSV recording request closed before startup completed')
  error.name = 'AbortError'
  return error
}

function getLiveStreamAbortError() {
  const error = new Error('Live stream stopped before activation completed')
  error.name = 'AbortError'
  return error
}

export function getReturnAudioPrepareStreamRequest(
  request: PrepareStreamRequest,
) {
  // ReturnAudioTranscoder writes this address into the input SDP's c= line.
  // FFmpeg uses that address for its local UDP bind, so it must be the
  // Homebridge address, not the HomeKit controller's target address.
  return {
    ...request,
    targetAddress: request.sourceAddress,
  }
}

/**
 * Which live view sends HomeKit's talk-back audio into a shared Ring call. Several HomeKit
 * viewers can share one call (hksvLiveViewers, or without HKSV), and each has its own talk-back
 * FFmpeg; mixing their RTP streams (each with its own SSRC, sequence and timestamps) into the
 * call's one return track would garble the audio. So the first viewer to send keeps it until it
 * stops, or until it has sent nothing for TALKBACK_IDLE_MS.
 */
const talkbackOwners = new WeakMap<object, { owner: object; lastPacketAt: number }>()
export const TALKBACK_IDLE_MS = 2000

/** Whether `viewer` may send talk-back audio into `call` now; takes the call if it is free. */
export function takeTalkback(call: object, viewer: object, now = Date.now()) {
  const current = talkbackOwners.get(call)
  if (current && current.owner !== viewer && now - current.lastPacketAt < TALKBACK_IDLE_MS) return false
  talkbackOwners.set(call, { owner: viewer, lastPacketAt: now })
  return true
}

/**
 * One talk-back packet (Opus RTP from the viewer's talk-back FFmpeg) into the Ring call, unless
 * another viewer of the same call has the talk-back (see takeTalkback).
 */
export function sendTalkbackPacket(
  call: Pick<StreamingSession, 'activateCameraSpeaker' | 'sendAudioPacket'>,
  viewer: object,
  state: { speakerActive: boolean },
  message: Buffer,
) {
  if (!takeTalkback(call, viewer)) return
  if (!state.speakerActive) {
    state.speakerActive = true
    call.activateCameraSpeaker()
  }
  // deserialize and send to Ring - werift will handle encryption and other header params
  try {
    call.sendAudioPacket(RtpPacket.deSerialize(message))
  } catch {
    // deSerialize will sometimes fail, but the errors can be ignored
  }
}

/** Frees `call`'s talk-back if `viewer` has it (its live view stopped). */
export function releaseTalkback(call: object, viewer: object) {
  if (talkbackOwners.get(call)?.owner === viewer) talkbackOwners.delete(call)
}

class StreamingSessionWrapper {
  audioSsrc = hap.CameraController.generateSynchronisationSource()
  videoSsrc = hap.CameraController.generateSynchronisationSource()
  audioSrtp = generateSrtpOptions()
  videoSrtp = generateSrtpOptions()
  audioSplitter = new RtpSplitter()
  videoSplitter = new RtpSplitter()
  transcodedAudioSplitter = new RtpSplitter()

  public streamingSession
  public prepareStreamRequest
  public ringCamera
  public start
  private sourceSession
  private subscriptions = new Subscription()
  private stopped = false
  private pipelineStops: Array<() => void> = []
  /** Called once when the session stops, however it stops (HomeKit, the watchdog, Ring). */
  onStopped?: () => void
  /** While HomeKit's start request is being handled (its answer tells HomeKit of a failure). */
  activating = false
  /** Stopped by itself (not by a request from HomeKit). */
  endedByItself = false

  constructor(
    sourceSession: MediaIngressLease,
    prepareStreamRequest: PrepareStreamRequest,
    ringCamera: RingCamera,
    start: number,
  ) {
    this.sourceSession = sourceSession
    this.streamingSession = sourceSession.session
    this.prepareStreamRequest = prepareStreamRequest
    this.ringCamera = ringCamera
    this.start = start

    const {
        targetAddress,
        video: { port: videoPort },
      } = prepareStreamRequest,
      // used to encrypt rtcp to HomeKit for keepalive
      videoSrtcpSession = new SrtcpSession(getSessionConfig(this.videoSrtp)),
      onReturnPacketReceived = new Subject()

    // Watch return packets to detect a dead stream from the HomeKit side
    // This can happen if the user force-quits the Home app
    this.videoSplitter.addMessageHandler(() => {
      // return packet from HomeKit
      onReturnPacketReceived.next(null)
      return null
    })
    this.audioSplitter.addMessageHandler(() => {
      // return packet from HomeKit
      onReturnPacketReceived.next(null)
      return null
    })
    this.subscriptions.add(
      merge(of(true).pipe(delay(15000)), onReturnPacketReceived)
        .pipe(debounceTime(5000))
        .subscribe(() => {
          logInfo(
            `Live stream for ${
              this.ringCamera.name
            } appears to be inactive. (${getDurationSeconds(start)}s)`,
          )
          this.stop()
        }),
    )

    // Periodically send a blank RTCP packet to the HomeKit video port
    // Without this, HomeKit assumes the stream is dead after 30 second and sends a stop request
    this.subscriptions.add(
      interval(500).subscribe(() => {
        const senderInfo = new RtcpSenderInfo({
            ntpTimestamp: BigInt(0),
            packetCount: 0,
            octetCount: 0,
            rtpTimestamp: 0,
          }),
          senderReport = new RtcpSrPacket({
            ssrc: this.videoSsrc,
            senderInfo: senderInfo,
          }),
          message = videoSrtcpSession.encrypt(senderReport.serialize())

        this.videoSplitter
          .send(message, {
            port: videoPort,
            address: targetAddress,
          })
          .catch(logError)
      }),
    )

    this.subscriptions.add(
      this.streamingSession.onCallEnded.pipe(take(1)).subscribe(() => {
        this.stop()
      }),
    )
  }

  private listenForAudioPackets(startStreamRequest: StartStreamRequest) {
    const {
        targetAddress,
        audio: { port: audioPort },
      } = this.prepareStreamRequest,
      timestampIncrement =
        startStreamRequest.audio.sample_rate *
        startStreamRequest.audio.packet_time,
      audioSrtpSession = new SrtpSession(getSessionConfig(this.audioSrtp))

    let runningTimestamp: number

    this.transcodedAudioSplitter.addMessageHandler(({ message }) => {
      let rtp: RtpPacket
      try {
        rtp = RtpPacket.deSerialize(message)
      } catch {
        // Not a valid RTP packet (too short, or a bad header length): dropped, so it doesn't reach
        // the rxjs unhandled-error path (logged per packet, or fatal if no handler is set).
        return null
      }

      // For some reason HAP uses RFC 3550 timestamps instead of following RTP Paylod
      // Format for Opus Speech and Audio Codec from RFC 7587 like everyone else.
      // This calculates and replaces the timestamps before forwarding to Homekit.
      if (!runningTimestamp) {
        runningTimestamp = rtp.header.timestamp
      }

      rtp.header.timestamp = runningTimestamp % 0xffffffff
      runningTimestamp += timestampIncrement

      // encrypt the packet
      const encryptedPacket = audioSrtpSession.encrypt(rtp.payload, rtp.header)

      // send the encrypted packet to HomeKit
      this.audioSplitter
        .send(encryptedPacket, {
          port: audioPort,
          address: targetAddress,
        })
        .catch(logError)

      return null
    })
  }

  async activate(request: StartStreamRequest) {
    if (this.stopped) {
      throw getLiveStreamAbortError()
    }

    let sentVideo = false
    const {
        targetAddress,
        video: { port: videoPort },
      } = this.prepareStreamRequest,
      // use to encrypt Ring video to HomeKit
      videoSrtpSession = new SrtpSession(getSessionConfig(this.videoSrtp))

    // Set up packet forwarding for video stream
    this.subscriptions.add(
      this.sourceSession.subscribeVideo(({ header, payload }) => {
        header.ssrc = this.videoSsrc
        header.payloadType = request.video.pt

        const encryptedPacket = videoSrtpSession.encrypt(payload, header)

        if (!sentVideo) {
          sentVideo = true
          logInfo(
            `Received stream data from ${
              this.ringCamera.name
            } (${getDurationSeconds(this.start)}s)`,
          )
        }

        this.videoSplitter
          .send(encryptedPacket, {
            port: videoPort,
            address: targetAddress,
          })
          .catch(logError)
      }),
    )

    const transcoder = await this.sourceSession.createTranscoder({
      input: ['-vn'],
      audio: [
        '-acodec',
        'libopus',
        '-application',
        'lowdelay',
        '-frame_duration',
        request.audio.packet_time.toString(),
        '-flags',
        '+global_header',
        '-ar',
        `${request.audio.sample_rate}k`,
        '-b:a',
        `${request.audio.max_bit_rate}k`,
        '-bufsize',
        `${request.audio.max_bit_rate * 4}k`,
        '-ac',
        `${request.audio.channel}`,
        '-payload_type',
        request.audio.pt,
        '-ssrc',
        this.audioSsrc,
        '-f',
        'rtp',
        `rtp://127.0.0.1:${await this.transcodedAudioSplitter.portPromise}`,
      ],
      video: false,
      output: [],
      label: `Live Audio (${this.ringCamera.name})`,
    })

    if (this.stopped) {
      transcoder.stop()
      throw getLiveStreamAbortError()
    }

    this.pipelineStops.push(() => transcoder.stop())

    const talkback = { speakerActive: false }
    // used to send return audio from HomeKit to Ring
    const returnAudioTranscodedSplitter = new RtpSplitter(({ message }) => {
        sendTalkbackPacket(this.streamingSession, this, talkback, message)
        return null
      })
    // Port first, so a failure here leaves nothing counted or open.
    let returnAudioPort: number
    try {
      returnAudioPort = await returnAudioTranscodedSplitter.portPromise
    } catch (e) {
      returnAudioTranscodedSplitter.close()
      throw e
    }
    if (this.stopped) {
      returnAudioTranscodedSplitter.close()
      throw getLiveStreamAbortError()
    }
    const releaseReturnAudioFfmpeg = hksvRecordingQueue.trackFfmpegProcess()
    let returnAudioTranscoder: ReturnAudioTranscoder
    try {
      returnAudioTranscoder = new ReturnAudioTranscoder({
        prepareStreamRequest: getReturnAudioPrepareStreamRequest(
          this.prepareStreamRequest,
        ),
        startStreamRequest: request,
        incomingAudioOptions: {
          ssrc: this.audioSsrc,
          rtcpPort: 0, // we don't care about rtcp for incoming audio
        },
        outputArgs: [
          '-acodec',
          'libopus',
          '-application',
          'lowdelay',
          '-frame_duration',
          '60',
          '-flags',
          '+global_header',
          '-ar',
          '48k',
          '-b:a',
          '48k',
          '-bufsize',
          '192k',
          '-ac',
          '2',
          '-f',
          'rtp',
          `rtp://127.0.0.1:${returnAudioPort}`,
        ],
        ffmpegPath: getFfmpegPath(),
        exitCallback: () => {
          releaseReturnAudioFfmpeg()
          this.stop()
        },
        logger: {
          info: logDebug,
          error: logError,
        },
        logLabel: `Return Audio (${this.ringCamera.name})`,
        returnAudioSplitter: this.audioSplitter,
      })
    } catch (e) {
      releaseReturnAudioFfmpeg()
      returnAudioTranscodedSplitter.close()
      throw e
    }
    // @homebridge/camera-utils' ffmpeg has no 'error' listener: a failed start (no ffmpeg, too
    // many processes) would be an unhandled 'error' event and end the whole bridge, alarm
    // included. Its spawn errors arrive on the next tick, so listening now is in time.
    const returnAudioFfmpeg = (
      returnAudioTranscoder as unknown as {
        ffmpegProcess?: { ff?: ChildProcess }
      }
    ).ffmpegProcess?.ff
    for (const emitter of [returnAudioFfmpeg, returnAudioFfmpeg?.stdout, returnAudioFfmpeg?.stderr]) {
      emitter?.on('error', (error: Error) => {
        logError(`Return Audio (${this.ringCamera.name}): ${error.message}`)
        this.stop()
      })
    }

    this.streamingSession.onCallEnded.pipe(take(1)).subscribe(() => {
      returnAudioTranscoder.stop()
      returnAudioTranscodedSplitter.close()
      releaseReturnAudioFfmpeg()
    })
    this.pipelineStops.push(() => {
      returnAudioTranscoder.stop()
      returnAudioTranscodedSplitter.close()
      releaseReturnAudioFfmpeg()
      releaseTalkback(this.streamingSession, this)
    })

    this.listenForAudioPackets(request)
    await returnAudioTranscoder.start()
    // A talk-back ffmpeg that failed to start stopped the stream meanwhile: report it to HomeKit.
    if (this.stopped) throw getLiveStreamAbortError()
  }

  stop() {
    if (this.stopped) {
      return
    }

    this.stopped = true
    this.subscriptions.unsubscribe()
    this.pipelineStops.splice(0).forEach((stop) => stop())
    this.audioSplitter.close()
    this.transcodedAudioSplitter.close()
    this.videoSplitter.close()
    this.sourceSession.release()
    this.onStopped?.()
  }
}

// HomeKit keeps a recording going while it sees motion and ends it itself; this cap only
// stops a recording that never ends (for example a stuck motion sensor keeping a battery
// doorbell's live call open). 60 s cut off normal visits mid-way in testing.
export const DEFAULT_MAX_RECORDING_SECONDS = 180

export function getMaxRecordingSeconds(config: RingPlatformConfig) {
  return (
    normalizeMediaConfig(config).recording.maxDurationSeconds ??
    DEFAULT_MAX_RECORDING_SECONDS
  )
}

// HomeKit tells the camera which frame rate and audio it wants recordings in (sample rates are
// sent as an index). Recordings use that frame rate and mono AAC-LC at that sample rate and
// bitrate, or no audio track when "Record Audio" is off in the Home app.
const hksvRecordingSampleRates = [8000, 16000, 24000, 32000, 44100, 48000]

export function getHksvRecordingFormatArguments(
  configuration: CameraRecordingConfiguration,
  videoArguments: string[],
  copy: boolean,
  audioActive: boolean,
) {
  const [width, height, fps] = configuration.videoCodec.resolution,
    sampleRate =
      hksvRecordingSampleRates[configuration.audioCodec.samplerate] ?? 16000,
    audioBitrate = configuration.audioCodec.bitrate || 32

  return {
    video: copy ? videoArguments : [...videoArguments, '-r', `${fps}`],
    audio: audioActive
      ? [
          '-acodec',
          'aac',
          '-profile:a',
          'aac_low',
          '-ac',
          '1',
          '-ar',
          `${sampleRate}`,
          '-b:a',
          `${audioBitrate}k`,
        ]
      : ['-an'],
    description: `HomeKit chose ${width}x${height} at ${fps} fps, ${configuration.videoCodec.parameters.bitRate} kbps, fragments ${configuration.mediaContainerConfiguration.fragmentLength} ms; sending ${copy ? 'video as received' : `video at ${fps} fps`}, audio ${audioActive ? `AAC mono ${sampleRate} Hz ${audioBitrate} kbps` : 'off'}`,
  }
}

// delay_moov: write the init segment (ftyp + moov) together with the first fragment instead
// of at the start, so moov carries the encoder's SPS/PPS. Encoders that emit them late (the
// Raspberry Pi's V4L2 encoder) otherwise leave an empty avcC, and HomeKit can't decode the
// recording. The first media fragment arrives no later than before.
export const HKSV_RECORDING_MOVFLAGS =
  'frag_keyframe+empty_moov+default_base_moof+delay_moov'

/**
 * How long a recording may go without FFmpeg output before it counts as stalled: longer than
 * the longest fragment (3 fragment lengths for copy, see getHksvFragmentDurationArguments), with
 * time for FFmpeg and Ring's connection; at least 20 s, at most 60 s.
 */
export function getHksvStallTimeoutMs(fragmentLengthMs: number) {
  return Math.min(Math.max(fragmentLengthMs * 3 + 5000, 20_000), 60_000)
}

/**
 * FFmpeg cuts a fragment at each keyframe (frag_keyframe) and, with -frag_duration, also once a
 * fragment is that long, even between keyframes, and HomeKit needs each fragment to start with
 * one. A copied recording has only Ring's keyframes, plus those requested every fragment
 * length, so it gets 3 fragment lengths: cut at keyframes, unless Ring sends none for that
 * long (then a fragment without one beats one that grows until the recording stalls or its
 * queue limit is reached). A transcoded one sets its own keyframe interval (-g) and keeps one
 * fragment length, as before.
 */
export function getHksvFragmentDurationArguments(videoCodec: string, fragmentLengthMs: number) {
  const maxFragmentMs = videoCodec === 'copy' ? fragmentLengthMs * 3 : fragmentLengthMs
  return ['-frag_duration', `${maxFragmentMs * 1000}`]
}

/**
 * Whether a camera gets HomeKit Secure Video. Unset settings mean what the settings form shows:
 * HKSV on, except for cameras running on battery (each recording opens a Ring live call, which
 * drains it). A battery model that is wired, like many doorbells, counts as wired.
 */
export function isHksvEnabled(
  config: Pick<RingPlatformConfig, 'enableHksv' | 'disableHksvOnBattery'>,
  operatingOnBattery: boolean,
) {
  return (
    config.enableHksv !== false &&
    !(config.disableHksvOnBattery !== false && operatingOnBattery)
  )
}

/** Live viewers per camera with HKSV off, as homebridge-ring allows. */
export const LIVE_VIEWERS_WITHOUT_HKSV = 10

/**
 * How many live views of one camera HomeKit may have at once. With HKSV on, hksvLiveViewers (1
 * to 10, 1 by default: each viewer has its own FFmpeg on the Homebridge host, sharing one Ring
 * call); with it off, 10, as homebridge-ring.
 */
export function getLiveViewerLimit(
  config: Pick<RingPlatformConfig, 'hksvLiveViewers'>,
  hksvEnabled: boolean,
) {
  if (!hksvEnabled) return LIVE_VIEWERS_WITHOUT_HKSV
  const viewers = config.hksvLiveViewers
  return typeof viewers === 'number' && Number.isInteger(viewers) && viewers >= 1 && viewers <= 10
    ? viewers
    : 1
}

/** Every camera's source, so they can all be stopped when Homebridge shuts down. */
const cameraSources = new Set<CameraSource>()

/**
 * Homebridge is shutting down: end every live view, recording and Ring call, so no FFmpeg (live
 * view, talk-back, recording) is left running after the bridge stops.
 */
export function shutDownCameraSources() {
  for (const source of cameraSources) {
    try {
      source.shutdown()
    } catch (e) {
      // One camera failing must not keep the others (or Ring's connection) open.
      logError(e)
    }
  }
}

export class CameraSource
  implements CameraStreamingDelegate, CameraRecordingDelegate
{
  public controller: CameraController
  public readonly isModern: boolean
  public readonly architecture: CameraArchitecture
  private sessions: { [sessionKey: string]: StreamingSessionWrapper } = {}
  private cachedSnapshot?: Buffer
  private cachedSnapshotAt = 0
  private ringCamera
  private config: RingPlatformConfig
  private mediaIngress
  private readonly accessoryUUID?: string
  private problemSubscription?: Disposable
  private shuttingDown = false

  private recordingActive = false
  private recordingConfiguration?: CameraRecordingConfiguration
  private recordingWaiters = new Map<number, () => void>()
  private activeRecordingSessions = new Map<number, () => void>()

  constructor(ringCamera: RingCamera, config: RingPlatformConfig, accessoryUUID?: string) {
    this.ringCamera = ringCamera
    this.config = config
    this.accessoryUUID = accessoryUUID
    this.mediaIngress = new RingMediaIngress(ringCamera)
    cameraSources.add(this)

    const enableHksv = isHksvEnabled(config, ringCamera.operatingOnBattery)
    const modernController = this.buildModernController(enableHksv)

    if (modernController) {
      this.controller = modernController
      this.isModern = true
      this.architecture = 'modern'
      logInfo(
        `Using modern HAP-NodeJS 2.4+ camera architecture for ${this.ringCamera.name}${enableHksv ? ' (HKSV3 recording enabled)' : ' (live view only)'}`,
      )
      return
    }

    this.isModern = false
    this.architecture = 'legacy'
    const controllerOptions = this.buildLegacyControllerOptions(enableHksv)
    if (enableHksv) {
      logInfo(`HKSV services enabled for ${this.ringCamera.name}`)
    }
    this.controller = new hap.CameraController(controllerOptions)
  }

  private buildLegacyControllerOptions(enableHksv: boolean): CameraControllerLegacyOptions {
    const config = this.config
    const controllerOptions: CameraControllerLegacyOptions = {
      cameraStreamCount: getLiveViewerLimit(config, enableHksv),
      delegate: this,
      streamingOptions: {
        supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [1920, 1024, 30],
            [1280, 720, 30],
            [1024, 768, 30],
            [640, 480, 30],
            [640, 360, 30],
            [480, 360, 30],
            [480, 270, 30],
            [320, 240, 30],
            [320, 240, 15], // Apple Watch requires this configuration
            [320, 180, 30],
          ],
          codec: {
            profiles: [H264Profile.BASELINE],
            levels: [H264Level.LEVEL3_1],
          },
        },
        audio: {
          codecs: [
            {
              type: AudioStreamingCodecType.OPUS,
              // required by watch
              samplerate: AudioStreamingSamplerate.KHZ_8,
            },
            {
              type: AudioStreamingCodecType.OPUS,
              samplerate: AudioStreamingSamplerate.KHZ_16,
            },
            {
              type: AudioStreamingCodecType.OPUS,
              samplerate: AudioStreamingSamplerate.KHZ_24,
            },
          ],
        },
      },
    }

    if (enableHksv) {
      const media = normalizeMediaConfig(config),
        prebufferLength = media.recording.prebufferLengthMs,
        fragmentLength = media.recording.fragmentLengthMs

      controllerOptions.recording = {
        delegate: this,
        options: {
          prebufferLength,
          overrideEventTriggerOptions: [
            hap.EventTriggerOption.MOTION,
            hap.EventTriggerOption.DOORBELL,
          ],
          mediaContainerConfiguration: {
            type: hap.MediaContainerType.FRAGMENTED_MP4,
            fragmentLength,
          },
          video: {
            type: hap.VideoCodecType.H264,
            parameters: {
              profiles: [
                H264Profile.BASELINE,
                H264Profile.MAIN,
                H264Profile.HIGH,
              ],
              levels: [
                H264Level.LEVEL3_1,
                H264Level.LEVEL3_2,
                H264Level.LEVEL4_0,
              ],
            },
            resolutions: getHksvRecordingResolutions(config),
          },
          audio: {
            codecs: {
              type: hap.AudioRecordingCodecType.AAC_LC,
              samplerate: [
                hap.AudioRecordingSamplerate.KHZ_16,
                hap.AudioRecordingSamplerate.KHZ_24,
                hap.AudioRecordingSamplerate.KHZ_32,
                hap.AudioRecordingSamplerate.KHZ_48,
              ],
              audioChannels: 1,
              bitrateMode: hap.AudioBitrate.VARIABLE,
            },
          },
        },
      }

    }

    return controllerOptions
  }

  private buildModernController(enableHksv: boolean): CameraController | undefined {
    const requested = getConfiguredCameraArchitecture(this.config)
    if (requested !== 'modern') {
      return undefined
    }

    if (!isHapModernCameraSupported(hap)) {
      logInfo(
        `${this.ringCamera.name}: media.architecture "modern" requested, but the running HAP-NodeJS does not support cameraCapabilities (requires 2.4.0+); falling back to legacy mode`,
      )
      return undefined
    }

    if (enableHksv && this.config.hideCameraMotionSensor) {
      logInfo(
        `${this.ringCamera.name}: media.architecture "modern" with HKSV recording requires a motion sensor; falling back to legacy mode because hideCameraMotionSensor is enabled`,
      )
      return undefined
    }

    const sensorUUID = hap.uuid.generate(
      `${this.accessoryUUID ?? `ring-camera:${this.ringCamera.id}`}:sensor:main`,
    )
    const delegate: MultiTierStreamingDelegate = {
      tierDemandStarted: (stream, signal) => this.startModernTierDemand(stream, signal),
      talkbackStarted: (talker) => this.createModernTalkbackSink(talker),
    }
    const cameraCapabilities = buildModernCameraCapabilities({
      sensorUUID,
      config: this.config,
      enableRecording: enableHksv,
      hapInstance: hap,
      delegate,
      snapshot: async (_request, signal) => {
        let snapshot = await this.getCurrentSnapshot()
        if (
          !snapshot &&
          !signal.aborted &&
          !this.ringCamera.isOffline &&
          !this.ringCamera.snapshotsAreBlocked &&
          !hasSnapshotsFromStream(this.ringCamera)
        ) {
          // Wait for the in-flight snapshot fetch started by getCurrentSnapshot() instead of
          // throwing on the first request after startup.
          await this.loadSnapshot()
          snapshot = this.cachedSnapshot
        }
        if (signal.aborted) {
          throw new Error('Snapshot request aborted')
        }
        if (!snapshot) {
          throw new Error('No Snapshot Cached')
        }
        return snapshot
      },
    })

    if (this.accessoryUUID && typeof hap.onCameraProblem === 'function') {
      this.problemSubscription = hap.onCameraProblem(this.accessoryUUID, (problem) => {
        if (problem.level === 'error') {
          logError(`[${this.ringCamera.name}] ${problem.sentence}`)
        } else {
          logInfo(`[${this.ringCamera.name}] ${problem.sentence}`)
        }
      })
    }

    try {
      return new hap.CameraController({
        cameraCapabilities,
        ...(enableHksv ? { sensors: { motion: true } } : {}),
      })
    } catch (error) {
      this.problemSubscription?.[Symbol.dispose]?.()
      this.problemSubscription = undefined
      logError(
        `Failed to initialize modern camera controller for ${this.ringCamera.name}; falling back to legacy mode`,
      )
      logError(error)
      return undefined
    }
  }

  private async startModernTierDemand(stream: TierStream, signal: AbortSignal): Promise<void> {
    if (this.shuttingDown || signal.aborted) {
      return
    }

    let ended = false
    let lease: MediaIngressLease | undefined
    let transcoder: IngressTranscoder | undefined
    let ringEndedSubscription: Subscription | undefined
    const demandAbort = new AbortController()
    const onParentAbort = () => demandAbort.abort()
    signal.addEventListener('abort', onParentAbort, { once: true })
    const demandSignal = demandAbort.signal

    const withDemandAbort = <T>(promise: Promise<T>): Promise<T> => {
      if (demandSignal.aborted) {
        return Promise.reject(getLiveStreamAbortError())
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(getLiveStreamAbortError())
        demandSignal.addEventListener('abort', onAbort, { once: true })
        promise.then(
          (value) => {
            demandSignal.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (error) => {
            demandSignal.removeEventListener('abort', onAbort)
            reject(error)
          },
        )
      })
    }

    stream.defer(() => {
      ended = true
      signal.removeEventListener('abort', onParentAbort)
      demandAbort.abort()
      ringEndedSubscription?.unsubscribe()
      ringEndedSubscription = undefined
      transcoder?.stop()
      transcoder = undefined
      lease?.release()
      lease = undefined
    })

    const label = `HKSV3 Tier ${stream.tier.id} (${this.ringCamera.name}, ${stream.reason})`
    try {
      lease = await this.mediaIngress.acquire(label, demandSignal)
      if (ended || demandSignal.aborted || this.shuttingDown) {
        return
      }

      const activeLease = lease
      ringEndedSubscription = activeLease.session.onCallEnded.pipe(take(1)).subscribe(() => {
        if (!ended && !this.shuttingDown) {
          stream.fail('Ring call ended')
          demandAbort.abort()
        }
      })

      const [sdp, audioIsOpus] = await Promise.all([
        activeLease.getSdp(demandSignal),
        withDemandAbort(activeLease.session.isUsingOpus),
      ])
      if (ended || demandSignal.aborted || this.shuttingDown) {
        return
      }

      const inputIsHevc = sdpHasHevcVideo(sdp)
      const capabilities = inputIsHevc ? undefined : await withDemandAbort(getFfmpegCapabilities())
      if (ended || demandSignal.aborted || this.shuttingDown) {
        return
      }

      const videoEncoder = selectHevcVideoEncoder(inputIsHevc, capabilities)
      const args = buildModernTierFfmpegArgs({
        tier: stream.tier,
        videoEncoder,
        includeAudio: stream.tier.sound,
        audioIsOpus,
      })

      logDebug(
        `${label}: starting fMP4 tier ${stream.tier.width}x${stream.tier.height}@${stream.tier.frameRate}fps (video=${videoEncoder}, audio=${stream.tier.sound ? (audioIsOpus ? 'opus-copy' : 'libopus') : 'off'})`,
      )

      transcoder = await activeLease.createTranscoder({
        signal: demandSignal,
        input: args.input,
        video: args.video,
        audio: args.audio,
        output: args.output,
        stdoutCallback: (chunk) => {
          if (!ended && !this.shuttingDown) {
            stream.write(chunk)
          }
        },
        onExit: () => {
          if (!ended && !this.shuttingDown) {
            stream.fail('Tier FFmpeg encoder exited')
          }
        },
        label,
      })
    } catch (error) {
      if (ended || demandSignal.aborted || this.shuttingDown || isAbortError(error)) {
        return
      }
      logError(`Failed to start ${label}`)
      logError(error)
      throw error
    }
  }

  private createModernTalkbackSink(talker: Talker): TalkbackSink {
    const viewer = {}
    const state = { speakerActive: false }
    let lastCall: StreamingSession | undefined

    talker.defer(() => {
      if (lastCall) {
        releaseTalkback(lastCall, viewer)
        lastCall = undefined
      }
    })

    return {
      write: (packet: Buffer) => {
        const call = this.mediaIngress.getActiveSession()
        if (!call) {
          return
        }
        if (lastCall && lastCall !== call) {
          releaseTalkback(lastCall, viewer)
          state.speakerActive = false
        }
        lastCall = call
        sendTalkbackPacket(call, viewer, state, packet)
      },
    }
  }

  updateMotionDetected(detected: boolean) {
    this.controller.updateMotionDetected?.(detected)
  }

  updateSourceState(state: 'available' | 'away' | 'recovering') {
    this.controller.updateSourceState?.(state)
  }

  private getHksvVideoArguments(capabilities?: FfmpegCapabilities) {
    const media = normalizeMediaConfig(this.config),
      {
        codec,
        crf,
        preset,
        bitrateKbps,
        maxBitrateKbps,
        bufferSizeKbps,
        rateControl,
        keyframeInterval,
      } = media.recording,
      selectedCodec = selectHksvVideoCodec(
        codec,
        capabilities,
        this.config,
      ),
      videoArguments = selectedCodec === 'copy'
        ? ['-vcodec', 'copy']
        : [
        '-vf',
        'scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-vcodec',
        selectedCodec,
        '-b:v',
        `${bitrateKbps}k`,
        ...(rateControl === 'cbr'
          ? [
            '-minrate',
            `${bitrateKbps}k`,
            '-maxrate',
            `${bitrateKbps}k`,
          ]
          : [
            '-maxrate',
            `${maxBitrateKbps}k`,
          ]),
        '-bufsize',
        `${bufferSizeKbps}k`,
        '-pix_fmt',
        'yuv420p',
        // FFmpeg's V4L2 encoder (Raspberry Pi) rejects named profiles ("Unable to parse
        // option value baseline", exit 234) and needs the numeric ID (66 = Baseline). It
        // accepts a numeric level but doesn't pass it on (the Pi still writes level 4.0).
        '-profile:v',
        selectedCodec === 'h264_v4l2m2m' ? '66' : 'baseline',
        '-level:v',
        selectedCodec === 'h264_v4l2m2m' ? '31' : '3.1',
        '-g',
        `${keyframeInterval}`,
      ]

    if (selectedCodec === 'copy') {
      return videoArguments
    }

    if (selectedCodec === 'libx264') {
      videoArguments.push(
        '-preset',
        preset,
        '-tune',
        'zerolatency',
        '-keyint_min',
        `${keyframeInterval}`,
        '-sc_threshold',
        '0',
      )

      if (rateControl !== 'cbr' && Number.isFinite(crf)) {
        videoArguments.push(
          '-crf',
          `${getIntegerConfigValue(crf, 23, 18, 35)}`,
        )
      }
    }

    if (selectedCodec === 'h264_videotoolbox') {
      videoArguments.push('-allow_sw', '1', '-realtime', '1')
    }

    return videoArguments
  }

  private previousLoadSnapshotPromise?: Promise<void>
  private previousLoadSnapshotUuid?: string
  async loadSnapshot(imageUuid?: string): Promise<void> {
    // cache a promise of the snapshot load
    // This prevents multiple concurrent requests for snapshot from pilling up and creating lots of logs
    if (this.previousLoadSnapshotPromise) {
      if (!imageUuid || imageUuid === this.previousLoadSnapshotUuid) {
        return this.previousLoadSnapshotPromise
      }
      // A snapshot by uuid (from a notification) while another load runs, which on a camera
      // that can't take one while recording may not succeed: load this one after it.
      await this.previousLoadSnapshotPromise.catch(() => undefined)
      return this.loadSnapshot(imageUuid)
    }

    this.previousLoadSnapshotUuid = imageUuid
    this.previousLoadSnapshotPromise = this.loadAndCacheSnapshot(imageUuid)

    try {
      await this.previousLoadSnapshotPromise
    } catch {
      // ignore errors
    } finally {
      // clear so another request can be made
      this.previousLoadSnapshotPromise = undefined
      this.previousLoadSnapshotUuid = undefined
    }
  }

  private async loadAndCacheSnapshot(imageUuid?: string) {
    const start = Date.now()
    logDebug(
      `Loading new snapshot into cache for ${this.ringCamera.name}${
        imageUuid ? ' by uuid' : ''
      }`,
    )

    try {
      const newSnapshot = await this.ringCamera.getSnapshot({ uuid: imageUuid })
      this.cachedSnapshot = newSnapshot
      this.cachedSnapshotAt = Date.now()

      logDebug(
        `Snapshot cached for ${this.ringCamera.name}${
          imageUuid ? ' by uuid' : ''
        } (${getDurationSeconds(start)}s)`,
      )
    } catch (e) {
      // Keep the last successful snapshot so HomeKit shows the cached image
      // instead of "No Response" when the camera is temporarily unavailable.
      logDebug(
        `Failed to cache snapshot for ${
          this.ringCamera.name
        } (${getDurationSeconds(
          start,
        )}s), The camera currently reports that it is ${
          this.ringCamera.isOffline ? 'offline' : 'online'
        }`,
      )

      // log additioanl snapshot error message if one is present
      const message = e instanceof Error ? e.message : ''
      if (message.includes('Snapshot')) {
        logDebug(message)
      }
    }
  }

  private streamSnapshotPromise?: Promise<Buffer | undefined>
  private lastRingAt = 0
  private callHoldTimers?: Set<ReturnType<typeof setTimeout>>

  /**
   * For a camera with snapshots from its stream: takes one frame from its Ring call (the one
   * already open, as on a ring or a live view, else a new one) and keeps it as its snapshot.
   * A capture already running is shared. `holdCallMs` keeps the call open that long after the
   * frame (or the failed try), for a recording that follows a ring. Never rejects; resolves with
   * the frame, or undefined if none came.
   */
  captureStreamSnapshot(reason: string, holdCallMs = 0): Promise<Buffer | undefined> {
    if (reason === 'ring') this.lastRingAt = Date.now()
    this.streamSnapshotPromise ??= this.takeStreamSnapshot(reason).finally(() => {
      this.streamSnapshotPromise = undefined
    })
    const capture = this.streamSnapshotPromise
    if (holdCallMs > 0) void this.holdCall(reason, capture, holdCallMs)
    return capture
  }

  /** Keeps the camera's Ring call open until `holdCallMs` after `capture` ends. */
  private async holdCall(reason: string, capture: Promise<unknown>, holdCallMs: number) {
    let lease: Awaited<ReturnType<RingMediaIngress['acquire']>>
    try {
      lease = await this.mediaIngress.acquire(`call held after ${reason}`)
    } catch {
      return // no call to hold; the capture logs why
    }
    await capture
    const timers = (this.callHoldTimers ??= new Set()),
      timer = setTimeout(() => {
        timers.delete(timer)
        lease.release()
      }, holdCallMs)
    timers.add(timer)
  }

  private async takeStreamSnapshot(reason: string) {
    const start = Date.now(),
      name = this.ringCamera.name
    let lease: Awaited<ReturnType<RingMediaIngress['acquire']>> | undefined,
      timer: ReturnType<typeof setTimeout> | undefined
    try {
      const controller = new AbortController()
      timer = setTimeout(() => controller.abort(), STREAM_SNAPSHOT_TIMEOUT_MS)
      lease = await this.mediaIngress.acquire(`snapshot (${reason})`, controller.signal)
      const chunks: Buffer[] = []
      const transcoder = await lease.createTranscoder({
        ...streamSnapshotFfmpegOptions(),
        signal: controller.signal,
        stdoutCallback: (data) => chunks.push(data),
        label: `${name} snapshot`,
      })
      controller.signal.addEventListener('abort', () => transcoder.stop(), { once: true })
      if (controller.signal.aborted) transcoder.stop()
      await transcoder.exited
      const frame = Buffer.concat(chunks)
      if (!isJpeg(frame)) {
        logInfo(`No snapshot from the stream for ${name} (${reason}, ${getDurationSeconds(start)}s)`)
        return undefined
      }
      this.cachedSnapshot = frame
      this.cachedSnapshotAt = Date.now()
      logInfo(`Snapshot taken from the stream for ${name} (${reason}, ${getDurationSeconds(start)}s)`)
      return frame
    } catch (e) {
      logInfo(`No snapshot from the stream for ${name} (${reason}, ${getDurationSeconds(start)}s)`)
      logDebug(e)
      return undefined
    } finally {
      clearTimeout(timer)
      lease?.release()
    }
  }

  private getCurrentSnapshot() {
    if (this.ringCamera.isOffline) {
      return readFileAsync(cameraOfflinePath)
    }

    // Ring has no snapshot for this camera: the last frame taken from its stream, kept until
    // the next (it is the latest visitor or live view), or a note saying when one will come.
    // Shortly after a ring, only a frame of that ring: never an earlier visitor's.
    if (hasSnapshotsFromStream(this.ringCamera)) {
      const ringing = Date.now() - this.lastRingAt < RING_FRAME_ONLY_MS
      if (ringing && this.cachedSnapshotAt < this.lastRingAt) {
        return readFileAsync(noFrameOfThisRingPath)
      }
      return this.cachedSnapshot ?? readFileAsync(noStreamSnapshotYetPath)
    }

    if (this.ringCamera.snapshotsAreBlocked) {
      return readFileAsync(snapshotsBlockedPath)
    }

    logDebug(
      `${
        this.cachedSnapshot ? 'Used cached snapshot' : 'No snapshot cached'
      } for ${this.ringCamera.name}`,
    )

    if (!this.ringCamera.hasSnapshotWithinLifetime) {
      this.loadSnapshot().catch(logError)
    }

    // May or may not have a snapshot cached. A failed load keeps the last one for a while, but
    // not past Ring's snapshot lifetime plus 2 minutes (as upstream): an hours-old image would
    // look current in the Home app.
    if (
      this.cachedSnapshot &&
      Date.now() - this.cachedSnapshotAt > this.ringCamera.snapshotLifeTime + 2 * 60_000
    ) {
      return undefined
    }
    return this.cachedSnapshot
  }

  // HAP calls the next three and ignores what they return: they run the async work and log a
  // rejection instead of leaving it unhandled.
  handleSnapshotRequest(
    request: SnapshotRequest,
    callback: SnapshotRequestCallback,
  ) {
    this.snapshotRequest(request, callback).catch((e: unknown) => {
      logError(`Snapshot request failed for ${this.ringCamera.name}`)
      logError(e)
    })
  }

  prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback) {
    this.prepare(request, callback).catch((e: unknown) => {
      logError(`Stream setup failed for ${this.ringCamera.name}`)
      logError(e)
    })
  }

  handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback) {
    this.streamRequest(request, callback).catch((e: unknown) => {
      logError(`Stream request failed for ${this.ringCamera.name}`)
      logError(e)
    })
  }

  private async snapshotRequest(
    _request: SnapshotRequest,
    callback: SnapshotRequestCallback,
  ) {
    try {
      const snapshot = await this.getCurrentSnapshot()

      if (!snapshot) {
        // return an error to prevent "empty image buffer" warnings
        return callback(new Error('No Snapshot Cached'))
      }

      // Not currently resizing the image.
      // HomeKit does a good job of resizing and doesn't seem to care if it's not right
      callback(undefined, snapshot)
    } catch (e) {
      logError(`Error fetching snapshot for ${this.ringCamera.name}`)
      logError(e)
      callback(toError(e))
    }
  }

  private async prepare(
    request: PrepareStreamRequest,
    callback: PrepareStreamCallback,
  ) {
    const start = Date.now()
    logInfo(`Preparing Live Stream for ${this.ringCamera.name}`)

    try {
      const sourceSession = await this.mediaIngress.acquire('live stream'),
        session = new StreamingSessionWrapper(
          sourceSession,
          request,
          this.ringCamera,
          start,
        )

      this.sessions[request.sessionID] = session
      // A session that stops by itself (HomeKit stopped sending, or Ring ended the call) leaves
      // the list too, and HomeKit is told it ended: it doesn't always send its stop request
      // then, and until it does, the camera counts as busy for other viewers (with HKSV on, a
      // camera allows hksvLiveViewers live views, 1 by default). Stops HomeKit asked for take it out of the list first.
      // During a start request, the error answer tells HomeKit instead (telling it twice could
      // close another viewer's newly set up session).
      session.onStopped = () => {
        if (this.sessions[request.sessionID] === session) {
          delete this.sessions[request.sessionID]
          session.endedByItself = true
          if (!session.activating) {
            this.controller?.forceStopStreamingSession(request.sessionID)
          }
        }
      }

      logInfo(
        `Stream Prepared for ${this.ringCamera.name} (${getDurationSeconds(
          start,
        )}s)`,
      )

      callback(undefined, {
        audio: {
          port: await session.audioSplitter.portPromise,
          ssrc: session.audioSsrc,
          srtp_key: session.audioSrtp.srtpKey,
          srtp_salt: session.audioSrtp.srtpSalt,
        },
        video: {
          port: await session.videoSplitter.portPromise,
          ssrc: session.videoSsrc,
          srtp_key: session.videoSrtp.srtpKey,
          srtp_salt: session.videoSrtp.srtpSalt,
        },
      })
    } catch (e) {
      logError(
        `Failed to prepare stream for ${
          this.ringCamera.name
        } (${getDurationSeconds(start)}s)`,
      )
      logError(e)
      callback(toError(e))
    }
  }

  private async streamRequest(
    request: StreamingRequest,
    callback: StreamRequestCallback,
  ) {
    const sessionID = request.sessionID,
      session = this.sessions[sessionID],
      requestType = request.type

    if (!session) {
      if (requestType === 'stop') {
        // It already stopped by itself (and left the list)
        callback()
        return
      }
      callback(new Error('Cannot find session for stream ' + sessionID))
      return
    }

    if (requestType === 'start') {
      logInfo(
        `Activating stream for ${this.ringCamera.name} (${getDurationSeconds(
          session.start,
        )}s)`,
      )
      try {
        session.activating = true
        await session.activate(request)
      } catch (e) {
        logError('Failed to activate stream')
        logError(e)
        // out of the list first: HomeKit gets this error, so it needn't be told it ended
        delete this.sessions[sessionID]
        session.stop()
        callback(new Error('Failed to activate stream'))

        return
      } finally {
        session.activating = false
      }
      if (session.endedByItself) {
        // it stopped by itself while starting: the error answer tells HomeKit
        callback(new Error('Stream ended while starting'))
        return
      }
      if (this.sessions[sessionID] !== session) {
        // HomeKit stopped it while starting and has already closed its side
        callback()
        return
      }
      logInfo(
        `Streaming active for ${this.ringCamera.name} (${getDurationSeconds(
          session.start,
        )}s)`,
      )
      // A camera Ring has no snapshot for gets one from this live view's call
      if (hasSnapshotsFromStream(this.ringCamera)) {
        void this.captureStreamSnapshot('live view')
      }
    } else if (requestType === 'stop') {
      logInfo(`Stopped Live Stream for ${this.ringCamera.name}`)
      // out of the list first: HomeKit stopped it, so it needn't be told it ended
      delete this.sessions[sessionID]
      session.stop()
    }

    callback()
  }

  updateRecordingActive(active: boolean) {
    this.recordingActive = active
    logInfo(`HKSV recording ${active ? 'enabled' : 'disabled'} for ${this.ringCamera.name}`)
  }

  updateRecordingConfiguration(
    configuration: CameraRecordingConfiguration | undefined,
  ) {
    this.recordingConfiguration = configuration
    this.recordingWaiters.forEach((wake) => wake())
    this.recordingWaiters.clear()

    if (configuration) {
      logInfo(
        `HKSV recording configuration updated for ${this.ringCamera.name} (fragmentLength=${configuration.mediaContainerConfiguration.fragmentLength}ms, prebuffer=${configuration.prebufferLength}ms)`,
      )
      return
    }

    logInfo(`HKSV recording configuration cleared for ${this.ringCamera.name}`)
  }

  async *handleRecordingStreamRequest(
    streamId: number,
    signal?: AbortSignal,
  ): AsyncGenerator<RecordingPacket> {
    logInfo(`HKSV recording stream requested for ${this.ringCamera.name} (streamId=${streamId})`)

    if (!this.recordingActive || !this.recordingConfiguration) {
      logDebug(
        `HKSV recording request ignored for ${this.ringCamera.name} because recording is not active or configured`,
      )
      // an error, not a return: HAP-NodeJS then closes the stream at once instead of keeping it
      // open (and answering further requests "busy") until its close timeout
      throw new hap.HDSProtocolError(hap.HDSProtocolSpecificErrorReason.NOT_ALLOWED)
    }

    const recordingConfiguration = this.recordingConfiguration
    const packetQueue: RecordingPacket[] = []
    let waitForPacket: (() => void) | undefined,
      queuedBytes = 0,
      closed = false,
      // HomeKit closed the stream (or Homebridge is shutting down), so it needn't be told it ended
      closedByHomeKit = false

    const fragmentLengthMs =
        recordingConfiguration.mediaContainerConfiguration.fragmentLength,
      maxQueuedBytes = normalizeMediaConfig(this.config).recording.maxQueuedBytes,
      parser = new FragmentedMp4Parser(maxQueuedBytes),
      start = Date.now()

    function wake() {
      waitForPacket?.()
      waitForPacket = undefined
    }

    function throwIfClosed() {
      if (closed) {
        throw getRecordingAbortError()
      }
    }

    let shouldSendEndOfStream = false,
      sentEndOfStream = false
    const queueAbortController = new AbortController()
    let stopActiveLiveCall: (() => void) | undefined
    let recordingTranscoder: IngressTranscoder | undefined
    let updateQueuedBytes: ((bytes: number) => void) | undefined

    const closeSessionWithEndOfStream = (sendEndOfStream = true) => {
        if (closed) {
          return
        }

        shouldSendEndOfStream ||= sendEndOfStream
        closed = true
        this.activeRecordingSessions.delete(streamId)
        if (!sendEndOfStream) {
          // HomeKit has already closed this stream. Do not keep yielding
          // buffered fragments while its AsyncGenerator cancellation unwinds.
          packetQueue.length = 0
          queuedBytes = 0
          updateQueuedBytes?.(0)
        }
        queueAbortController.abort()
        recordingTranscoder?.stop()
        stopActiveLiveCall?.()
        wake()
      },
      closeSession = () => {
        closeSessionWithEndOfStream(false)
      },
      enqueuePacket = (packet: RecordingPacket) => {
        if (closed) {
          return
        }

        queuedBytes += packet.data.length
        updateQueuedBytes?.(queuedBytes)

        if (queuedBytes > maxQueuedBytes) {
          logInfo(
            `HKSV recording queue limit reached for ${this.ringCamera.name} (streamId=${streamId}, queuedBytes=${queuedBytes}, maxQueuedBytes=${maxQueuedBytes})`,
          )
          closeSessionWithEndOfStream()
          return
        }

        packetQueue.push(packet)
        wake()
      }

    const closeSessionForHomeKit = () => {
        closedByHomeKit = true
        closeSession()
      },
      abortRecordingStream = closeSessionForHomeKit
    signal?.addEventListener('abort', abortRecordingStream, { once: true })
    if (signal?.aborted) {
      abortRecordingStream()
    }

    this.recordingWaiters.set(streamId, closeSession)
    this.activeRecordingSessions.set(streamId, closeSessionForHomeKit)

    let sourceSession: MediaIngressLease | undefined
    let liveCall: StreamingSession | undefined
    let keyFrameTimer: ReturnType<typeof setInterval> | undefined
    let maxRecordingTimer: ReturnType<typeof setTimeout> | undefined
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    let releaseQueueSlot: (() => void) | undefined
    const stallTimeoutMs = getHksvStallTimeoutMs(fragmentLengthMs)

    const resetStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer)
      }

      stallTimer = setTimeout(() => {
        logInfo(
          `HKSV recording stream stalled for ${this.ringCamera.name} (streamId=${streamId}, timeoutMs=${stallTimeoutMs})`,
        )
        closeSessionWithEndOfStream()
      }, stallTimeoutMs)
    }

    try {
      const queueLease = await hksvRecordingQueue.acquireLease({
        signal: queueAbortController.signal,
        cameraId: String(this.ringCamera.id),
        timeoutMs: 30_000,
      })
      releaseQueueSlot = () => queueLease.release()
      updateQueuedBytes = (bytes) => queueLease.setQueuedBytes(bytes)
      throwIfClosed()

      const capabilities = hksvCodecNeedsCapabilities(this.config)
          ? await getFfmpegCapabilities()
          : undefined,
        videoArguments = this.getHksvVideoArguments(capabilities),
        videoCodecIndex = videoArguments.indexOf('-vcodec'),
        selectedVideoCodec = videoCodecIndex >= 0
          ? String(videoArguments[videoCodecIndex + 1])
          : 'unknown'

      throwIfClosed()

      logInfo(
        `Starting HKSV recording pipeline for ${this.ringCamera.name} (streamId=${streamId}, profile=${normalizeMediaConfig(this.config).profile}, video=${selectedVideoCodec})`,
      )

      sourceSession = await this.mediaIngress.acquire(
        'HKSV recording',
        queueAbortController.signal,
      )
      liveCall = sourceSession.session
      stopActiveLiveCall = () => sourceSession?.release()
      throwIfClosed()
      resetStallTimer()

      liveCall.onCallEnded.pipe(take(1)).subscribe(() => {
        closeSessionWithEndOfStream()
      })

      const maxRecordingSeconds = getMaxRecordingSeconds(this.config)

      if (maxRecordingSeconds) {
        maxRecordingTimer = setTimeout(() => {
          logInfo(
            `HKSV recording stream reached max duration for ${this.ringCamera.name} (streamId=${streamId}, maxSeconds=${maxRecordingSeconds})`,
          )
          closeSessionWithEndOfStream()
        }, maxRecordingSeconds * 1000)
      }

      const recordingFormat = getHksvRecordingFormatArguments(
        recordingConfiguration,
        videoArguments,
        selectedVideoCodec === 'copy',
        Boolean(
          this.controller.recordingManagement?.recordingManagementService.getCharacteristic(
            hap.Characteristic.RecordingAudioActive,
          ).value,
        ),
      )
      logInfo(
        `HKSV recording format for ${this.ringCamera.name}: ${recordingFormat.description}`,
      )

      recordingTranscoder = await sourceSession.createTranscoder({
        signal: queueAbortController.signal,
        video: recordingFormat.video,
        audio: recordingFormat.audio,
        output: [
          '-movflags',
          HKSV_RECORDING_MOVFLAGS,
          ...getHksvFragmentDurationArguments(selectedVideoCodec, fragmentLengthMs),
          '-fflags',
          '+genpts',
          '-reset_timestamps',
          '1',
          '-f',
          'mp4',
          'pipe:1',
        ],
        stdoutCallback: (data) => {
          if (closed) {
            return
          }

          try {
            for (const packet of parser.append(data)) {
              if (closed) {
                break
              }

              resetStallTimer()
              enqueuePacket(packet)
            }
          } catch (error) {
            logError(
              `Failed to parse HKSV recording output for ${this.ringCamera.name} (streamId=${streamId})`,
            )
            logError(error)
            closeSessionWithEndOfStream()
          }
        },
        label: `HKSV Recording (${this.ringCamera.name})`,
        onExit: () => closeSessionWithEndOfStream(),
      })

      liveCall.requestKeyFrame()
      keyFrameTimer = setInterval(() => {
        if (
          closed ||
          (selectedVideoCodec !== 'copy' && parser.hasInitializationSegment)
        ) {
          if (keyFrameTimer) {
            clearInterval(keyFrameTimer)
            keyFrameTimer = undefined
          }
          return
        }

        liveCall?.requestKeyFrame()
      }, selectedVideoCodec === 'copy' ? Math.max(fragmentLengthMs, 1000) : 2000)

      // The init segment goes to HomeKit at once; each fragment is held until the next one
      // arrives, so the last fragment can carry isLast when the recording ends. HAP-NodeJS
      // sends nothing for an empty packet, so a recording that ends with no fragment left to
      // carry isLast ends with an error instead (below).
      let initSegmentSent = false

      while (
        !closed ||
        packetQueue.length ||
        (shouldSendEndOfStream && !sentEndOfStream)
      ) {
        if (
          packetQueue.length &&
          (closed || !initSegmentSent || packetQueue.length > 1)
        ) {
          initSegmentSent = true
          const packet = packetQueue.shift()!
          queuedBytes -= packet.data.length
          updateQueuedBytes?.(queuedBytes)

          if (closed && shouldSendEndOfStream && !packetQueue.length) {
            packet.isLast = true
            sentEndOfStream = true
          }

          yield packet
          continue
        }

        if (closed && shouldSendEndOfStream && !sentEndOfStream) {
          break
        }

        await new Promise<void>((resolve) => {
          waitForPacket = resolve
          this.recordingWaiters.set(streamId, closeSession)
        })
      }
    } catch (e) {
      if (!isAbortError(e)) {
        logError(`Failed to stream HKSV recording for ${this.ringCamera.name}`)
        logError(e)
      }
      closeSessionWithEndOfStream()
    } finally {
      logInfo(
        `HKSV recording pipeline ended for ${this.ringCamera.name} (streamId=${streamId}, duration=${getDurationSeconds(start)}s, queuedBytes=${queuedBytes})`,
      )

      this.recordingWaiters.delete(streamId)
      this.activeRecordingSessions.delete(streamId)

      if (keyFrameTimer) {
        clearInterval(keyFrameTimer)
      }

      if (maxRecordingTimer) {
        clearTimeout(maxRecordingTimer)
      }

      if (stallTimer) {
        clearTimeout(stallTimer)
      }

      signal?.removeEventListener('abort', abortRecordingStream)
      sourceSession?.release()
      recordingTranscoder?.stop()
      await recordingTranscoder?.exited

      updateQueuedBytes?.(0)
      releaseQueueSlot?.()
    }

    // Ended without isLast, and not by HomeKit: a failed start, the Ring call ending before a
    // fragment, or a new recording configuration. Returning would leave HAP-NodeJS waiting for
    // HomeKit to close the stream (it can't, it wasn't told it ended) and answer the next
    // recording request "busy" until its close timeout; an error makes it close the stream now.
    if (!sentEndOfStream && !closedByHomeKit && !signal?.aborted) {
      throw new hap.HDSProtocolError(hap.HDSProtocolSpecificErrorReason.UNEXPECTED_FAILURE)
    }
  }

  shutdown() {
    this.shuttingDown = true
    this.problemSubscription?.[Symbol.dispose]?.()
    this.problemSubscription = undefined
    for (const timer of this.callHoldTimers ?? []) clearTimeout(timer)
    this.callHoldTimers?.clear()
    for (const [sessionId, session] of Object.entries(this.sessions)) {
      delete this.sessions[sessionId]
      session.stop()
    }
    for (const streamId of [...this.activeRecordingSessions.keys()]) {
      this.closeRecordingStream(streamId, 'Homebridge shutting down')
    }
    this.mediaIngress.shutdown()
  }

  // HAP passes its reason code; the plugin's own shutdown passes text
  closeRecordingStream(streamId: number, reason: HDSProtocolSpecificErrorReason | string | undefined) {
    logInfo(
      `HKSV recording stream closed for ${this.ringCamera.name} (streamId=${streamId}, reason=${String(reason)})`,
    )

    this.activeRecordingSessions.get(streamId)?.()
    this.recordingWaiters.get(streamId)?.()
    this.activeRecordingSessions.delete(streamId)
    this.recordingWaiters.delete(streamId)
  }

  acknowledgeStream(streamId: number) {
    logDebug(
      `HKSV recording stream acknowledged for ${this.ringCamera.name} (streamId=${streamId})`,
    )
  }
}
