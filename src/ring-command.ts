import type { Location } from 'ring-client-api'
import type { RingRestClient } from 'ring-client-api/rest-client'
import { firstValueFrom } from 'rxjs'
import { filter, timeout } from 'rxjs/operators'

/**
 * How long a command from HomeKit (unlock, lock, the alarm, the location mode) may take to reach
 * Ring. Below HomeKit's own limit for an answer, so the Home app can show the error.
 */
export const RING_COMMAND_TIMEOUT_MS = 7000
/** How long a command waits for Ring's connection (the location's websocket) to be up. */
export const RING_CONNECTION_WAIT_MS = 5000

export class RingCommandError extends Error {}

type RestOptions = Parameters<RingRestClient['request']>[0]

/**
 * Sends a command through Ring's REST API, but only now. ring-client-api retries a request without
 * a response forever (and waits for its session and token first, which it retries too), so during
 * an internet outage an unlock would be sent, and the door opened, when the internet returns.
 * This gives up after `ms`, or when `cancel` aborts (a lock after an unlock): the request is then
 * aborted, so even if ring-client-api gets to it later, it fails at once instead of being sent.
 */
export async function sendRestCommand<T = unknown>(
  restClient: RingRestClient,
  options: RestOptions,
  what: string,
  cancel?: AbortSignal,
  ms = RING_COMMAND_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController(),
    abort = (reason: Error) => {
      if (!controller.signal.aborted) controller.abort(reason)
    },
    onCancel = () => abort(new RingCommandError(`${what}: cancelled`)),
    timer = setTimeout(
      () => abort(new RingCommandError(`${what}: Ring didn't answer within ${ms / 1000} s, so it was not sent`)),
      ms,
    )
  if (cancel?.aborted) onCancel()
  cancel?.addEventListener('abort', onCancel, { once: true })
  const request = restClient.request<T>({
    ...options,
    // No retries without a response, and the fetch itself is aborted with the command
    allowNoResponse: true,
    signal: controller.signal,
  })
  // A late failure of an abandoned request (ring-client-api reaching it after the abort) is expected
  request.catch(() => undefined)
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        const rejectWithReason = () => reject(controller.signal.reason as Error)
        if (controller.signal.aborted) rejectWithReason()
        controller.signal.addEventListener('abort', rejectWithReason, { once: true })
      }),
    ])
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
  }
}

/**
 * Waits up to `ms` for the location's websocket to be connected. ring-client-api's sendMessage
 * waits for a connection without a limit, so during an outage a lock, unlock or alarm command
 * would be sent when the internet returns. With this in front, a command is sent right away or
 * not at all: call the send synchronously after this resolves (no await in between).
 * Connected: undefined, at once (nothing to wait for, so the caller needn't yield).
 */
export function waitForConnection(
  location: Location,
  what: string,
  ms = RING_CONNECTION_WAIT_MS,
): Promise<void> | undefined {
  if (location.onConnected.getValue()) return undefined
  return waitForConnectionAsync(location, what, ms)
}

async function waitForConnectionAsync(location: Location, what: string, ms: number) {
  try {
    await firstValueFrom(location.onConnected.pipe(filter(Boolean), timeout({ first: ms })))
  } catch {
    throw new RingCommandError(`${what}: not connected to Ring for ${ms / 1000} s, so it was not sent`)
  }
}
