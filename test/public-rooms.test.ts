import { finalizeEvent, generateSecretKey, type VerifiedEvent } from 'nostr-tools/pure'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomList, watchRooms, type RoomsState } from '../src/renderer/src/public-rooms'

const KIND = 31234
const TOPIC = 'test-public-rooms'
const NOW = 1_800_000_000
const host = generateSecretKey()

interface Fields { d?: string; at?: number; status?: string; key?: Uint8Array; tags?: Record<string, string[] | null> }
function listing({ d = 'room-1', at = NOW, status = 'open', key = host, tags = {} }: Fields = {}) {
  const all: Record<string, string[] | null> = {
    d: [d], t: [TOPIC], expiration: [String(at + 90)], status: [status],
    ...(status === 'open' ? { code: ['ABCDEF'], arena: ['Main hall'], mode: ['Free for all'], seats: ['2', '8'], build: ['1.2.3'] } : {}),
    ...tags,
  }
  // As parsed from a relay: without the library's own mark that it signed the event.
  return JSON.parse(JSON.stringify(finalizeEvent({
    kind: KIND, created_at: at, content: '',
    tags: Object.entries(all).flatMap(([name, value]) => value ? [[name, ...value]] : []),
  }, key))) as VerifiedEvent
}
const room = { arena: 'Main hall', mode: 'Free for all', riders: 2, seats: 8, build: '1.2.3' }

describe('RoomList', () => {
  let list: RoomList
  beforeEach(() => { list = new RoomList({ kind: KIND, topic: TOPIC }) })

  it('shows a listed room once, however many relays carry it', () => {
    const event = listing()
    list.accept(event, NOW)
    list.accept(structuredClone(event), NOW)
    expect(list.open(NOW)).toEqual([room])
  })

  it('keeps a closed room closed when a slower relay sends the older listing', () => {
    const open = listing({ at: NOW - 30 })
    list.accept(listing({ at: NOW - 5, status: 'closed' }), NOW)
    list.accept(open, NOW)
    expect(list.open(NOW)).toEqual([])
    list.accept(listing({ at: NOW }), NOW)
    expect(list.open(NOW)).toEqual([room])
  })

  it('drops a listing 90 seconds after it was made, whatever its own expiry says', () => {
    list.accept(listing({ tags: { expiration: [String(NOW + 9999)] } }), NOW)
    expect(list.open(NOW + 89)).toHaveLength(1)
    expect(list.open(NOW + 90)).toEqual([])
    list.accept(listing({ d: 'short', tags: { expiration: [String(NOW + 10)] } }), NOW)
    expect(list.open(NOW + 10)).toEqual([])
  })

  it('hides full rooms and puts the fullest first', () => {
    list.accept(listing({ d: 'a', tags: { arena: ['Quiet'], seats: ['1', '8'] } }), NOW)
    list.accept(listing({ d: 'b', tags: { arena: ['Busy'], seats: ['7', '8'] } }), NOW)
    list.accept(listing({ d: 'c', tags: { arena: ['Full'], seats: ['8', '8'] } }), NOW)
    expect(list.open(NOW).map(each => each.arena)).toEqual(['Busy', 'Quiet'])
  })

  it('ignores listings that are forged, malformed or for another game', () => {
    const bad: unknown[] = [
      null, 'text', {}, { ...listing(), kind: 1 }, { ...listing(), tags: [['d', 7]] },
      { ...listing(), tags: listing({ tags: { arena: ['Forged'] } }).tags },
      listing({ at: NOW + 200 }), listing({ at: NOW - 90 }), listing({ status: 'paused' }),
      ...([
        { t: ['another-game'] }, { d: null }, { d: ['x'.repeat(65)] }, { expiration: null }, { expiration: ['soon'] },
        { seats: ['9', '8'] }, { seats: ['0', '0'] }, { seats: ['-1', '8'] }, { seats: ['2'] },
        { arena: ['x'.repeat(41)] }, { arena: ['two\nlines'] }, { arena: ['flip\u202Eped'] }, { mode: ['  '] }, { build: null },
      ] as Record<string, string[] | null>[]).map(tags => listing({ tags })),
    ]
    for (const event of bad) list.accept(event, NOW)
    expect(list.open(NOW)).toEqual([])
  })

  it('stops at 64 rooms but still updates the ones it has', () => {
    for (let i = 0; i < 70; i++) list.accept(listing({ d: `room-${i}`, at: NOW - 1 }), NOW)
    expect(list.open(NOW)).toHaveLength(64)
    list.accept(listing({ d: 'room-0', status: 'closed' }), NOW)
    expect(list.open(NOW)).toHaveLength(63)
  })
})

describe('watchRooms', () => {
  class FakeSocket {
    static all: FakeSocket[] = []
    sent: string[] = []
    closed = false
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    constructor(readonly url: string) { FakeSocket.all.push(this) }
    send(data: string): void { this.sent.push(data) }
    close(): void { if (!this.closed) { this.closed = true; this.onclose?.() } }
    receive(...message: unknown[]): void { this.onmessage?.({ data: JSON.stringify(message) }) }
  }
  const source = { kind: KIND, topic: TOPIC, relays: ['wss://one.test', 'wss://two.test'], joinArgs: ['--join'] }
  let states: RoomsState[]
  let stop: () => void

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW * 1000 })
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.all = []
    states = []
    stop = watchRooms(source, state => states.push(state))
  })
  afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('asks each relay for this game only and reports an empty list as live', () => {
    const [one] = FakeSocket.all
    one.onopen!()
    expect(JSON.parse(one.sent[0])).toEqual(['REQ', 'rooms', { kinds: [KIND], '#t': [TOPIC], limit: 64 }])
    expect(states).toEqual([{ status: 'connecting', rooms: [] }])
    one.receive('EOSE', 'rooms')
    expect(states.at(-1)).toEqual({ status: 'live', rooms: [] })
  })

  it('removes a room that runs out with no further events', () => {
    FakeSocket.all[0].receive('EVENT', 'rooms', listing())
    expect(states.at(-1)!.rooms).toEqual([room])
    vi.advanceTimersByTime(91_000)
    expect(states.at(-1)!.rooms).toEqual([])
  })

  it('says when no relay can be reached, then recovers', () => {
    const [one, two] = FakeSocket.all
    one.close()
    expect(states.at(-1)!.status).toBe('connecting')
    vi.advanceTimersByTime(8000) // the second never answers
    expect(two.closed).toBe(true)
    expect(states.at(-1)!.status).toBe('offline')
    vi.advanceTimersByTime(5000)
    const retried = FakeSocket.all.at(-1)!
    retried.receive('EOSE', 'rooms')
    expect(states.at(-1)!.status).toBe('live')
  })

  it('closes every connection and stops retrying when the panel closes', () => {
    FakeSocket.all[0].close()
    stop()
    const count = FakeSocket.all.length
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(count)
    expect(FakeSocket.all.every(socket => socket.closed)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
