// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Game } from '../src/shared/types'
import type { RoomsState } from '../src/renderer/src/public-rooms'
import { capabilitiesFor, controlsFor, ReadyPanel, readyStatusFor } from '../src/renderer/src/ui/ready-panel'

const rooms = vi.hoisted(() => ({ change: undefined as ((state: RoomsState) => void) | undefined, stop: vi.fn() }))
vi.mock('../src/renderer/src/public-rooms', () => ({
  watchRooms: (_source: unknown, onChange: (state: RoomsState) => void) => { rooms.change = onChange; return rooms.stop },
}))

function game(overrides: Partial<Game> = {}): Game {
  return {
    id: 'test-game',
    name: 'Test Game',
    kind: 'web',
    url: 'https://game.example/play',
    gameId: 'test-game',
    logo: '',
    order: 1,
    network: 'required',
    available: true,
    ...overrides,
  }
}

describe('Ready to Play facts', () => {
  it('distinguishes offline-ready, online, and blocked games', () => {
    expect(readyStatusFor(game({ localSite: true })).label).toBe('OFFLINE READY')
    expect(readyStatusFor(game()).tone).toBe('online')
    expect(readyStatusFor(game({ available: false, availabilityReason: 'Missing binary' }))).toMatchObject({
      label: 'NOT READY',
      detail: 'Missing binary',
      tone: 'blocked',
    })
  })

  it('prefers explicit player-facing control hints and adds the shell exit gesture', () => {
    expect(controlsFor(game({
      inputModes: ['gamepad', 'keyboard'],
      controlHints: ['LEFT STICK = MOVE', 'Ⓐ = FIRE'],
    }))).toEqual([
      'LEFT STICK = MOVE',
      'Ⓐ = FIRE',
      'VIEW + MENU = RETURN TO ARCADE',
    ])
  })

  it('does not claim a cabinet exit gesture for games without gamepad input', () => {
    expect(controlsFor(game({ inputModes: ['keyboard'] }))).toEqual(['KEYBOARD'])
  })

  it('renders only requested cabinet capabilities', () => {
    expect(capabilitiesFor(game({ capabilities: { nostrSign: true, walletPay: false } }))).toEqual([
      'GUEST NOSTR SIGNING',
    ])
    expect(capabilitiesFor(game({ capabilities: {} }))).toEqual(['NO EXTRA CABINET ACCESS'])
  })
})

describe('ReadyPanel', () => {
  afterEach(() => vi.restoreAllMocks())
  beforeEach(() => { document.body.innerHTML = '<main id="host"><section id="cabinet"></section></main>' })

  it('confirms an available game and closes the modal', () => {
    const onConfirm = vi.fn()
    const panel = new ReadyPanel(document.getElementById('host')!, { onConfirm })
    const selected = game({ developer: 'Arcade Studio', genres: ['arcade'], sessionMinutes: 5 })

    panel.open(selected)
    expect(panel.isOpen).toBe(true)
    expect((document.querySelector('.ready-overlay') as HTMLElement).inert).toBe(false)
    expect(document.querySelector('.ready-name')?.textContent).toBe('Test Game')
    expect(document.querySelector('.ready-byline')?.textContent).toContain('Arcade Studio')
    expect(document.querySelector('.ready-manifest')?.textContent).toBe('MANIFEST V1')
    expect((document.getElementById('cabinet') as HTMLElement).inert).toBe(true)

    panel.confirm()
    expect(panel.isOpen).toBe(false)
    expect((document.querySelector('.ready-overlay') as HTMLElement).inert).toBe(true)
    expect(onConfirm).toHaveBeenCalledWith(selected)
    expect((document.getElementById('cabinet') as HTMLElement).inert).toBe(false)
  })

  it('does not request focus on its Start button after the launch closes it', () => {
    const queued = new Map<number, () => void>()
    let next = 0
    vi.spyOn(window, 'setTimeout').mockImplementation(handler => {
      const id = ++next
      queued.set(id, handler as () => void)
      return id
    })
    vi.spyOn(window, 'clearTimeout').mockImplementation(id => { queued.delete(Number(id)) })
    const panel = new ReadyPanel(document.getElementById('host')!, { onConfirm: vi.fn() })
    const start = document.querySelector('.ready-start') as HTMLButtonElement
    const focus = vi.spyOn(start, 'focus')
    panel.open(game())
    panel.confirm()
    for (const run of queued.values()) run()
    expect(focus).not.toHaveBeenCalled()
  })

  it('does not request focus from a replaced or dismissed panel opening', () => {
    const queued = new Map<number, () => void>()
    let next = 0
    vi.spyOn(window, 'setTimeout').mockImplementation(handler => {
      const id = ++next
      queued.set(id, handler as () => void)
      return id
    })
    vi.spyOn(window, 'clearTimeout').mockImplementation(id => { queued.delete(Number(id)) })
    const panel = new ReadyPanel(document.getElementById('host')!, { onConfirm: vi.fn() })
    const start = vi.spyOn(document.querySelector('.ready-start') as HTMLButtonElement, 'focus')
    const cancel = vi.spyOn(document.querySelector('.ready-cancel') as HTMLButtonElement, 'focus')
    panel.open(game())
    panel.open(game({ available: false }))
    for (const run of queued.values()) run()
    expect(start).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    queued.clear(); cancel.mockClear()
    panel.open(game({ available: false }))
    panel.close()
    for (const run of queued.values()) run()
    expect(cancel).not.toHaveBeenCalled()
    expect((document.getElementById('cabinet') as HTMLElement).inert).toBe(false)
  })

  describe('public rooms', () => {
    const publicRooms = { kind: 31234, topic: 'test-public-rooms', relays: ['wss://relay.test'], joinArgs: ['--join'] }
    const native = () => game({ kind: 'appimage', exec: '/games/test', url: undefined, publicRooms })
    const join = () => document.querySelector('.ready-join') as HTMLButtonElement
    const listed = () => [...document.querySelectorAll('.ready-room-list li')].map(li => li.textContent)
    const room = (arena: string) => ({ arena, mode: 'Free for all', riders: 2, seats: 8, build: '1.2.3' })
    let onConfirm: ReturnType<typeof vi.fn>, onJoin: ReturnType<typeof vi.fn>, panel: ReadyPanel
    beforeEach(() => {
      rooms.change = undefined; rooms.stop.mockClear()
      onConfirm = vi.fn(); onJoin = vi.fn()
      panel = new ReadyPanel(document.getElementById('host')!, { onConfirm: onConfirm as (g: Game) => void, onJoin: onJoin as (g: Game) => void })
    })

    it('starts the game by default and joins only when Join is chosen', () => {
      const selected = native()
      panel.open(selected)
      expect(panel.move(1)).toBe(false)
      panel.confirm()
      expect(onConfirm).toHaveBeenCalledWith(selected)
      expect(onJoin).not.toHaveBeenCalled()

      panel.open(selected)
      expect(panel.move(-1)).toBe(true)
      expect(document.activeElement).toBe(join())
      rooms.change!({ status: 'live', rooms: [room('Late arrival')] })
      expect(document.activeElement).toBe(join())
      panel.confirm()
      expect(onJoin).toHaveBeenCalledWith(selected)
      expect(onConfirm).toHaveBeenCalledOnce()

      panel.open(selected) // the last choice is not remembered
      panel.confirm()
      expect(onConfirm).toHaveBeenCalledTimes(2)
    })

    it('keeps a choice made before the opening focus arrives', () => {
      vi.useFakeTimers()
      try {
        panel.open(native())
        panel.move(-1)
        vi.runAllTimers()
        expect(document.activeElement).toBe(join())
        panel.confirm()
        expect(onJoin).toHaveBeenCalledOnce()
        expect(onConfirm).not.toHaveBeenCalled()
      } finally { vi.useRealTimers() }
    })

    it('says what it knows about the list', () => {
      panel.open(native())
      rooms.change!({ status: 'connecting', rooms: [] })
      expect(listed()).toEqual(['LOOKING FOR ROOMS…'])
      rooms.change!({ status: 'live', rooms: [] })
      expect(listed()).toEqual(['NONE LISTED RIGHT NOW'])
      rooms.change!({ status: 'offline', rooms: [] })
      expect(listed()).toEqual(['CANNOT REACH THE ROOM LIST'])
      rooms.change!({ status: 'live', rooms: ['<b>One</b>', 'Two', 'Three', 'Four', 'Five'].map(room) })
      expect(listed()).toEqual([
        '<b>One</b> · 2/8Free for all · 1.2.3', 'Two · 2/8Free for all · 1.2.3', 'Three · 2/8Free for all · 1.2.3',
      ])
      expect(document.querySelector('.ready-rooms h3')?.textContent).toBe('PUBLIC ROOMS · 5')
    })

    it('listens only while a panel with rooms is open', () => {
      panel.open(native())
      panel.close()
      expect(rooms.stop).toHaveBeenCalledOnce()
      rooms.change = undefined
      panel.open(game())
      expect(rooms.change).toBeUndefined()
      expect(join().hidden).toBe(true)
      expect(panel.move(-1)).toBe(false)
      panel.open({ ...native(), available: false })
      expect(join().hidden).toBe(true)
    })
  })

  it('never confirms a blocked game', () => {
    const onConfirm = vi.fn()
    const panel = new ReadyPanel(document.getElementById('host')!, { onConfirm })
    panel.open(game({ available: false }))
    panel.confirm()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(panel.isOpen).toBe(true)
  })

  it('reports the declared manifest version and closes on Escape', () => {
    const onCancel = vi.fn()
    const panel = new ReadyPanel(document.getElementById('host')!, { onConfirm: vi.fn(), onCancel })
    panel.open(game({ manifestVersion: 2 }))

    expect(document.querySelector('.ready-manifest')?.textContent).toBe('MANIFEST V2')
    document.querySelector('.ready-overlay')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    expect(panel.isOpen).toBe(false)
    expect(onCancel).toHaveBeenCalledOnce()
  })
})
