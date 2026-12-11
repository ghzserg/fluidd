import { SocketActions } from '@/api/socketActions'
import { Globals } from '@/globals'
import { isMoonrakerNotFoundError } from '@/util/is-socket-error'
import { createState as createSocketState } from '../../socket/state'
import type { RootState } from '../../types'
import { actions } from '../actions'
import { createState } from '../state'

vi.mock('@/api/socketActions', () => ({
  SocketActions: {
    printerInfo: vi.fn(async () => {}),
    printerObjectsList: vi.fn(async () => {}),
    serverInfo: vi.fn(async () => {})
  }
}))

vi.mock('@/globals', () => ({
  Globals: {
    KLIPPY_RETRY_DELAY: 1000
  }
}))

vi.mock('@/eventBus', () => ({ EventBus: {} }))
vi.mock('@/plugins/i18n', () => ({ default: {} }))

const createContext = (): Parameters<typeof actions.onServerInfo>[0] => {
  const state = createState()

  return {
    state,
    rootState: { socket: { ...createSocketState(), status: 'ready' } } as RootState,
    commit: vi.fn((mutation: string, payload: Moonraker.Server.InfoResponse) => {
      if (mutation === 'setServerInfo') state.info = payload
    }),
    dispatch: vi.fn(async () => {}),
    getters: {},
    rootGetters: {}
  }
}

const info = (klippyState: Moonraker.Server.KlippyState): Moonraker.Server.InfoResponse => ({
  ...createState().info,
  klippy_connected: klippyState !== 'disconnected',
  klippy_state: klippyState
})

const notFound = { code: -32601, message: 'Method not found' }

describe('onServerInfo during Klippy restart', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('handles missing RPC methods during startup and retries until ready', async () => {
    const context = createContext()

    vi.mocked(SocketActions.printerInfo).mockRejectedValueOnce(notFound)
    vi.mocked(SocketActions.printerObjectsList).mockRejectedValueOnce(notFound)

    await actions.onServerInfo(context, info('startup'))

    expect(SocketActions.printerInfo).toHaveBeenCalledWith({
      suppressError: isMoonrakerNotFoundError
    })
    expect(SocketActions.printerObjectsList).toHaveBeenCalledWith({
      suppressError: isMoonrakerNotFoundError
    })

    await vi.advanceTimersByTimeAsync(Globals.KLIPPY_RETRY_DELAY)
    expect(SocketActions.serverInfo).toHaveBeenCalledTimes(1)

    await actions.onServerInfo(context, info('ready'))

    expect(SocketActions.printerInfo).toHaveBeenLastCalledWith({
      suppressError: undefined
    })
    expect(SocketActions.printerObjectsList).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(Globals.KLIPPY_RETRY_DELAY)
    expect(SocketActions.serverInfo).toHaveBeenCalledTimes(1)
  })

  it.each(['ready', 'error', 'shutdown'] as const)(
    'does not suppress missing methods in Klippy state %s',
    async klippyState => {
      const context = createContext()

      vi.mocked(SocketActions.printerInfo).mockRejectedValueOnce(notFound)
      await actions.onServerInfo(context, info(klippyState))

      expect(SocketActions.printerInfo).toHaveBeenCalledWith({ suppressError: undefined })
    }
  )

  it('does not request printer methods while Klippy is disconnected', async () => {
    await actions.onServerInfo(createContext(), info('disconnected'))

    expect(SocketActions.printerInfo).not.toHaveBeenCalled()
    expect(SocketActions.printerObjectsList).not.toHaveBeenCalled()
  })

  it('cancels the retry when the server store is reset', async () => {
    const context = createContext()

    await actions.onServerInfo(context, info('startup'))
    await actions.reset(context)
    await vi.advanceTimersByTimeAsync(Globals.KLIPPY_RETRY_DELAY)

    expect(SocketActions.serverInfo).not.toHaveBeenCalled()
  })

  it('does not send a pending retry while the socket reconnects', async () => {
    const context = createContext()

    await actions.onServerInfo(context, info('startup'))
    context.rootState.socket.status = 'connecting'
    await vi.advanceTimersByTimeAsync(Globals.KLIPPY_RETRY_DELAY)

    expect(SocketActions.serverInfo).not.toHaveBeenCalled()
  })

  it('handles a connection loss during a retry', async () => {
    vi.mocked(SocketActions.serverInfo).mockRejectedValueOnce(new Error('Socket disconnected'))

    await actions.onServerInfo(createContext(), info('startup'))
    await vi.advanceTimersByTimeAsync(Globals.KLIPPY_RETRY_DELAY)

    expect(SocketActions.serverInfo).toHaveBeenCalledTimes(1)
  })
})
