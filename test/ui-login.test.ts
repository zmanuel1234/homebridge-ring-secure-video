import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { InvalidAuthResponseError } from 'ring-client-api/rest-client'
import { getSystemId } from '../src/config.js'
import { loginClient, tokenErrorMessage } from '../src/homebridge-ui/login.js'

type Options = object

test("the settings page's 2FA step after a server restart signs in as the same device (dgreif/ring#1941)", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ring-login-'))
  try {
    const created: Options[] = [],
      create = (options: Options) => {
        created.push(options)
        return { options }
      },
      credentials = { email: 'someone@example.com', password: 'secret' }

    // asking for the code: a new client
    const asking = loginClient(undefined, credentials, dir, create)
    // entering it with the same server: that client again, nothing new is created
    assert.equal(loginClient(asking, credentials, dir, create), asking)
    assert.equal(created.length, 1)
    // entering it after the server restarted: a new client with the same identity
    loginClient(undefined, credentials, dir, create)
    assert.equal(created.length, 2)
    assert.deepEqual(created[1], created[0])
    assert.deepEqual(created[0], {
      ...credentials,
      controlCenterDisplayName: 'homebridge-ring-secure-video',
      systemId: getSystemId(dir),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('without a storage folder the sign-in still names the plugin, without a system id', () => {
  let options: Options | undefined
  loginClient(undefined, { email: 'a', password: 'b' }, undefined, (o: Options) => (options = o))
  assert.deepEqual(options, {
    email: 'a',
    password: 'b',
    controlCenterDisplayName: 'homebridge-ring-secure-video',
    systemId: undefined,
  })
})

test("a token answer without a refresh token isn't shown as a wrong code", () => {
  const message = tokenErrorMessage(new InvalidAuthResponseError('no refresh token'))
  assert.doesNotMatch(message, /check the code/)
  assert.match(message, /sent no refresh token/)
  assert.equal(
    tokenErrorMessage(new Error('Verification Code is invalid or expired')),
    'Please check the code and try again (Verification Code is invalid or expired)',
  )
})
