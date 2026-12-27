import { manifestFields, sessionDataEnv } from '../../shared/game-manifest'
import type { Game } from '../../shared/types'
import clusterFlock from './games/cluster-flock/game.json'
import peckingOrder from './games/pecking-order/game.json'
import stampede from './games/stampede/game.json'

/** Pictures beside each game's tile: `logo` for the game, `hero` for a full-screen picture. */
const ART = import.meta.glob<string>('./games/*/{logo,hero}.*', { eager: true, query: '?url', import: 'default' })
const art = (folder: string, name: string) => Object.entries(ART).find(([path]) => path.startsWith(`./games/${folder}/${name}.`))?.[1]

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
  if (typeof meta.exec !== 'string' || !meta.exec) throw new Error('The tile needs an exec. Web games do not run here.')
  const env = sessionDataEnv(meta, 'appimage')
  const available = env !== null
  return {
    id,
    kind: 'appimage',
    exec: meta.exec,
    ...manifestFields(id, meta, 'appimage'),
    sessionData: env ? { env } : undefined,
    logo: meta.textLogo === true ? '' : remoteArt(meta.logoUrl),
    hero: remoteArt(meta.heroUrl) || undefined,
    available,
    availabilityReason: available ? undefined : 'Session data setting is invalid.',
  }
}

/** The games the web cabinet shows: the ones built on Fray, for multiplayer without a game server. */
export const FRAY_GAMES = Object.entries({ 'pecking-order': peckingOrder, stampede, 'cluster-flock': clusterFlock }).map(([folder, manifest]) => ({
  ...tileFromManifest(JSON.stringify(manifest)), logo: art(folder, 'logo') ?? '', hero: art(folder, 'hero'),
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
