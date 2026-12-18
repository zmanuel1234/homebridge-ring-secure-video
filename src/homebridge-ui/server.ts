/* eslint-disable no-console */
import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils'

import { RingRestClient } from 'ring-client-api/rest-client'
import { readDeviceList } from '../device-list.js'
import { loginClient, tokenErrorMessage } from './login.js'

interface LoginRequest {
  email: string
  password: string
}

interface TokenRequest {
  email: string
  password: string
  code: string
}

const newRingClient = (options: ConstructorParameters<typeof RingRestClient>[0]) =>
  new RingRestClient(options)

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}

class PluginUiServer extends HomebridgePluginUiServer {
  restClient?: RingRestClient

  constructor() {
    super()

    try {
      this.onRequest('/send-code', this.generateCode)
      this.onRequest('/token', this.generateToken)
      this.onRequest('/devices', this.listDevices)
      this.ready()
    } catch (error) {
      console.error('Failed to initialize plugin UI server', error)
      throw error
    }
  }

  /** The Ring devices the plugin saw when it last started (none yet before its first start). */
  listDevices = () => {
    const folder = this.homebridgeStoragePath
    return { list: folder ? (readDeviceList(folder) ?? null) : null }
  }

  generateCode = async ({ email, password }: LoginRequest) => {
    try {
      this.restClient = loginClient(undefined, { email, password }, this.homebridgeStoragePath, newRingClient)

      const { refresh_token } = await this.restClient.getCurrentAuth()

      // If we get here, 2fa was not required.  I'm not sure this is possible anymore, but it's here just in case
      return { refreshToken: refresh_token }
    } catch (e) {
      const codePrompt = this.restClient?.promptFor2fa

      if (codePrompt) {
        console.log(codePrompt)
        return { codePrompt }
      }

      console.error('Failed to generate Ring refresh token', e)
      throw new RequestError(getErrorMessage(e), e)
    }
  }

  generateToken = async ({ email, password, code }: TokenRequest) => {
    try {
      // use the existing restClient to avoid sending a code again
      this.restClient = loginClient(this.restClient, { email, password }, this.homebridgeStoragePath, newRingClient)

      const authResponse = await this.restClient.getAuth(code)

      return { refreshToken: authResponse.refresh_token }
    } catch (e) {
      console.error(`Failed to get a Ring refresh token with the 2fa code: ${getErrorMessage(e)}`)
      throw new RequestError(tokenErrorMessage(e), e)
    }
  }
}

function startPluginUiServer() {
  try {
    return new PluginUiServer()
  } catch (error) {
    console.error('Plugin UI server failed to start', error)
    return undefined
  }
}

startPluginUiServer()
