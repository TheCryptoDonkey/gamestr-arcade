import { manifestFields, sessionDataEnv, validWebUrl } from '../../shared/game-manifest'
import { gamePhoneSpec } from '../../shared/phone-specs'
import type { Game } from '../../shared/types'

/** Tiles a tester has added. They stay in this browser and are never sent anywhere. */
const STORE = 'gamestr-cabinet-tiles'
export const MAX_TILE_BYTES = 64 * 1024
const MAX_TILES = 12

type Manifest = Record<string, any>

/** A picture the page may load, or nothing. */
function remoteArt(value: unknown): string {
  return typeof value === 'string' && value.startsWith('https://') && URL.canParse(value) ? value : ''
}

/** Read one `game.json` as the arcade would with the game installed. Throws with a message for the tester. */
export function tileFromManifest(text: string): Game {
  if (text.length > MAX_TILE_BYTES) throw new Error('That file is too large to be a game.json.')
  let meta: Manifest
  try { meta = JSON.parse(text) } catch { throw new Error('That file is not valid JSON.') }
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) throw new Error('That file is not a game.json.')
  const label = [meta.gameId, meta.name].find(value => typeof value === 'string' && /[a-z0-9]/i.test(value)) as string | undefined
  if (!label) throw new Error('The tile needs a name or a gameId.')
  // An arcade takes the id from the tile's folder, which a single file does not carry.
  const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const native = typeof meta.exec === 'string' && meta.exec !== ''
  if (!native && typeof meta.url !== 'string') throw new Error('The tile needs an exec or a url.')
  const kind = native ? 'appimage' : 'web'
  const env = sessionDataEnv(meta, kind)
  const available = env !== null && (native || validWebUrl(meta.url))
  return {
    id,
    kind,
    ...(native ? { exec: meta.exec } : { url: meta.url }),
    ...manifestFields(id, meta, kind),
    sessionData: env ? { env } : undefined,
    logo: meta.textLogo === true ? '' : remoteArt(meta.logoUrl),
    hero: remoteArt(meta.heroUrl) || undefined,
    available,
    availabilityReason: available ? undefined : native ? 'Session data setting is invalid.' : 'Game URL is invalid.',
  }
}

/** Always on the web cabinet, so a phone and controller can be tried without a tile of your own. */
export const CONTROLLER_TEST = tileFromManifest(JSON.stringify({
  manifestVersion: 2,
  name: 'Controller test',
  tagline: 'Check a phone or controller',
  exec: '/usr/games/controller-test',
  sessionDataEnv: 'CONTROLLER_TEST_DATA_DIR',
  accent: '#80efcf',
  genres: ['test'],
  inputModes: ['gamepad', 'keyboard'],
  controller: { adapter: 'native', phoneProtocol: 'joystick-pipe-v1', profile: { ...gamePhoneSpec, name: 'Controller test' } },
  network: 'offline',
}))

function stored(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

/** The tester's tiles, newest first. */
export function testTiles(): Game[] {
  return stored().flatMap(text => { try { return [tileFromManifest(text)] } catch { return [] } })
}

/** Keep a tile, replacing any earlier copy of it. */
export function addTile(text: string): Game {
  const tile = tileFromManifest(text)
  const others = stored().filter(item => { try { return tileFromManifest(item).id !== tile.id } catch { return false } })
  try { localStorage.setItem(STORE, JSON.stringify([text, ...others].slice(0, MAX_TILES))) }
  catch { throw new Error('This browser will not keep the tile. Private windows often block storage.') }
  return tile
}

export function removeTiles(): void {
  try { localStorage.removeItem(STORE) } catch { /* nothing was kept */ }
}
