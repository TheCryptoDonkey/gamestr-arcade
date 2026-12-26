import { verifyEvent } from 'nostr-tools/pure'
import type { GameRooms } from '../../shared/types'

/** One room a host has listed, as the Ready panel shows it. */
export interface PublicRoom {
  arena: string
  mode: string
  riders: number
  seats: number
  build: string
}

export interface RoomsState {
  /** `connecting` until a relay has sent its list, `offline` while none can be reached. */
  status: 'connecting' | 'live' | 'offline'
  /** Rooms with a free seat, fullest first. */
  rooms: PublicRoom[]
}

/** Seconds a listing counts for after it was made, whatever its own expiry says. */
const LIFETIME_SEC = 90
/** A listing dated further ahead of this clock is ignored. */
const CLOCK_LEAD_SEC = 120
const MAX_ROOMS = 64
const MAX_TEXT = 40
const RETRY_MS = 5000
/** A relay that has not sent its list by now counts as out of reach. */
const REPLY_MS = 8000

interface Listing {
  created: number
  expires: number
  /** Absent once the host has closed the room. */
  room?: PublicRoom
}

function plain(text: string | undefined): string | null {
  const value = text?.trim() ?? ''
  return value && [...value].length <= MAX_TEXT && !/\p{C}/u.test(value) ? value : null
}

function count(text: string | undefined): number | null {
  return text !== undefined && /^\d{1,3}$/.test(text) ? Number(text) : null
}

function readRoom(value: (name: string) => string[] | undefined): PublicRoom | null {
  const [riders, seats] = [count(value('seats')?.[0]), count(value('seats')?.[1])]
  const [arena, mode, build] = [plain(value('arena')?.[0]), plain(value('mode')?.[0]), plain(value('build')?.[0])]
  if (riders === null || !seats || riders > seats || !arena || !mode || !build) return null
  return { arena, mode, riders, seats, build }
}

/** The current listings of one game. Anyone can publish one, so every field is checked. */
export class RoomList {
  private readonly listings = new Map<string, Listing>()

  constructor(private readonly source: Pick<GameRooms, 'kind' | 'topic'>) {}

  accept(raw: unknown, now: number): void {
    if (typeof raw !== 'object' || raw === null) return
    const event = raw as Parameters<typeof verifyEvent>[0]
    if (event.kind !== this.source.kind || !Number.isSafeInteger(event.created_at) || typeof event.pubkey !== 'string'
      || !Array.isArray(event.tags) || event.tags.length > 32
      || !event.tags.every(tag => Array.isArray(tag) && tag.every(item => typeof item === 'string'))) return
    const value = (name: string): string[] | undefined => event.tags.find(tag => tag[0] === name)?.slice(1)
    const d = value('d')?.[0]
    if (value('t')?.[0] !== this.source.topic || !d || d.length > 64) return

    const created = event.created_at
    const expires = Math.min(Number(value('expiration')?.[0]), created + LIFETIME_SEC)
    if (!(expires > now) || created > now + CLOCK_LEAD_SEC) return
    const status = value('status')?.[0]
    const room = status === 'open' ? readRoom(value) : undefined
    if (room === null || (status !== 'open' && status !== 'closed')) return

    const key = `${event.pubkey}:${d}`
    const known = this.listings.get(key)
    this.expire(now)
    if (known ? known.created >= created : this.listings.size >= MAX_ROOMS) return
    if (!verifyEvent(event)) return
    // A closed listing is kept until it runs out, so a slower relay's copy of
    // the open one it replaced cannot bring the room back.
    this.listings.set(key, { created, expires, room })
  }

  open(now: number): PublicRoom[] {
    this.expire(now)
    return [...this.listings.values()]
      .flatMap(({ room }) => room && room.riders < room.seats ? [room] : [])
      .sort((a, b) => b.riders - a.riders || a.seats - b.seats || a.arena.localeCompare(b.arena))
  }

  private expire(now: number): void {
    for (const [key, listing] of this.listings) if (listing.expires <= now) this.listings.delete(key)
  }
}

/** Follow a game's public rooms until the returned function is called. */
export function watchRooms(source: GameRooms, onChange: (state: RoomsState) => void): () => void {
  const list = new RoomList(source)
  const relays = new Map<string, { socket?: WebSocket; state: 'waiting' | 'synced' | 'failed'; timer?: number }>()
  let stopped = false
  let shown = ''

  const publish = (): void => {
    if (stopped) return
    const states = [...relays.values()].map(relay => relay.state)
    const status = states.includes('synced') ? 'live' : states.includes('waiting') ? 'connecting' : 'offline'
    const state: RoomsState = { status, rooms: list.open(Math.floor(Date.now() / 1000)) }
    const next = JSON.stringify(state)
    if (next === shown) return
    shown = next
    onChange(state)
  }

  const connect = (url: string): void => {
    const relay = relays.get(url)!
    let socket: WebSocket
    const fail = (): void => {
      if (stopped || relay.socket !== socket) return
      window.clearTimeout(relay.timer)
      relay.socket = undefined
      relay.state = 'failed'
      socket.close()
      relay.timer = window.setTimeout(() => connect(url), RETRY_MS)
      publish()
    }
    socket = new WebSocket(url)
    relay.socket = socket
    relay.timer = window.setTimeout(fail, REPLY_MS)
    socket.onopen = () => socket.send(JSON.stringify(
      ['REQ', 'rooms', { kinds: [source.kind], '#t': [source.topic], limit: MAX_ROOMS }],
    ))
    socket.onmessage = event => {
      if (stopped || relay.socket !== socket) return
      let message: unknown
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (!Array.isArray(message) || message[1] !== 'rooms') return
      if (message[0] === 'EVENT') list.accept(message[2], Math.floor(Date.now() / 1000))
      else if (message[0] === 'EOSE') { window.clearTimeout(relay.timer); relay.state = 'synced' }
      else if (message[0] === 'CLOSED') { fail(); return }
      publish()
    }
    socket.onclose = fail
  }

  for (const url of source.relays) relays.set(url, { state: 'waiting' })
  publish()
  for (const url of relays.keys()) connect(url)
  // A listing can run out with nothing arriving to say so.
  const tick = window.setInterval(publish, 1000)
  return () => {
    stopped = true
    window.clearInterval(tick)
    for (const relay of relays.values()) {
      window.clearTimeout(relay.timer)
      relay.socket?.close()
    }
  }
}
