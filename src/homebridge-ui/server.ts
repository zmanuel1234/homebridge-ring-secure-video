/* eslint-disable no-console */
import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils'

import { InvalidAuthResponseError, RingRestClient } from 'ring-client-api/rest-client'
import { ringLoginIdentity } from '../config.js'

interface LoginRequest {
  email: string
  password: string
}

interface TokenRequest {
  email: string
  password: string
  code: string
}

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
      this.ready()
    } catch (error) {
      console.error('Failed to initialize plugin UI server', error)
      throw error
    }
  }

  generateCode = async ({ email, password }: LoginRequest) => {
    try {
      this.restClient = new RingRestClient({
        email,
        password,
        ...ringLoginIdentity(this.homebridgeStoragePath),
      })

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
      // use the existing restClient to avoid sending a token again; if the settings page's
      // server restarted since the code was sent, sign in as the same device as before
      this.restClient =
        this.restClient ||
        new RingRestClient({
          email,
          password,
          ...ringLoginIdentity(this.homebridgeStoragePath),
        })

      const authResponse = await this.restClient.getAuth(code)

      return { refreshToken: authResponse.refresh_token }
    } catch (e) {
      // Ring accepted the code but its answer had no refresh token: the code isn't the problem
      if (e instanceof InvalidAuthResponseError) {
        console.error(`Failed to get a Ring refresh token: ${e.message}`)
        throw new RequestError(e.message, e)
      }

      // Usually a wrong or expired code, but Ring's reason (e.g. an error page, or an answer
      // without a refresh token) is shown too
      const reason = getErrorMessage(e)
      console.error(`Failed to get a Ring refresh token with the 2fa code: ${reason}`)
      throw new RequestError(`Please check the code and try again (${reason})`, e)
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
