import { InvalidAuthResponseError, RingRestClient } from 'ring-client-api/rest-client'
import { ringLoginIdentity } from '../config.js'

type RestClientOptions = ConstructorParameters<typeof RingRestClient>[0]

/**
 * The Ring client for a step of the settings page's sign-in: the one that asked for the 2FA
 * code if there is one (so no new code is sent), else a new one that signs in as the same
 * device to Ring, even if the settings page's server restarted between the two steps
 * (dgreif/ring#1941).
 */
export function loginClient<Client = RingRestClient>(
  existing: Client | undefined,
  { email, password }: { email: string; password: string },
  homebridgeStoragePath: string | undefined,
  create: (options: RestClientOptions) => Client = (options) =>
    new RingRestClient(options) as Client,
) {
  return (
    existing ??
    create({
      email,
      password,
      ...ringLoginIdentity(homebridgeStoragePath),
    })
  )
}

/** What the settings page shows when entering the 2FA code didn't give a Ring token. */
export function tokenErrorMessage(error: unknown) {
  // Ring accepted the code but its answer had no refresh token: the code isn't the problem
  if (error instanceof InvalidAuthResponseError) {
    return 'Ring accepted the code but sent no refresh token. Try again; if this keeps happening, update the plugin.'
  }
  // Usually a wrong or expired code, but Ring's reason (an error page, say) is shown too
  const reason = error instanceof Error ? error.message : String(error)
  return `Please check the code and try again (${reason})`
}
