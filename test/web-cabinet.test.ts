import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanGames } from '../src/main/scanner'
import { CONTROLLER_TEST, MAX_TILE_BYTES, tileFromManifest } from '../src/web/cabinet/tiles'
import { webCabinetData } from '../tools/web-cabinet-data'

const tile = {
  manifestVersion: 2,
  name: 'Paper Planes',
  gameId: 'paper-planes',
  exec: 'paper-planes',
  args: ['--play'],
  sessionDataEnv: 'PAPER_DATA_DIR',
  players: { min: 1, max: 4 },
  controller: { adapter: 'native', phoneProtocol: 'joystick-pipe-v1', profile: { version: 1, name: 'Paper Planes', slots: { joyL: { mode: 'xy' }, A: { label: 'Fold' } } } },
  publicRooms: { kind: 30999, topic: 'paper-planes-test', relays: ['wss://rooms.example.com/'], joinArgs: ['--lobby'] },
}

describe('tiles on the web cabinet', () => {
  let games: string
  beforeEach(async () => { games = await mkdtemp(join(tmpdir(), 'web-cabinet-')) })
  afterEach(() => rm(games, { recursive: true, force: true }))

  it.each([
    ['a native game', tile],
    ['a web game', { name: 'Paper Planes', gameId: 'paper-planes', url: 'https://planes.example.com/', genres: ['arcade'] }],
    ['an unusable data setting', { ...tile, sessionDataEnv: 'PATH' }],
    ['unusable rooms', { ...tile, publicRooms: { ...tile.publicRooms, kind: 1 } }],
  ])('reads %s as an arcade with the game installed does', async (_name, manifest) => {
    await mkdir(join(games, 'paper-planes'))
    await writeFile(join(games, 'paper-planes/game.json'), JSON.stringify(manifest))
    await writeFile(join(games, 'paper-planes/paper-planes'), '')
    const [scanned] = await scanGames(games)
    const read = tileFromManifest(JSON.stringify(manifest))
    // The folder supplies these, and a single file has no folder.
    const folder = { exec: undefined, sounds: undefined }
    expect({ ...read, ...folder }).toEqual({ ...scanned, ...folder })
  })

  it.each([
    ['not json', 'That file is not valid JSON.'],
    ['[]', 'That file is not a game.json.'],
    ['{"exec":"x"}', 'The tile needs a name or a gameId.'],
    ['{"name":"Planes"}', 'The tile needs an exec or a url.'],
    [' '.repeat(MAX_TILE_BYTES + 1), 'That file is too large to be a game.json.'],
  ])('refuses %.20s', (text, reason) => {
    expect(() => tileFromManifest(text)).toThrow(reason)
  })

  it('loads only secure remote pictures', () => {
    const read = (logoUrl: string) => tileFromManifest(JSON.stringify({ ...tile, logoUrl })).logo
    expect(read('https://planes.example.com/logo.png')).toBe('https://planes.example.com/logo.png')
    expect(read('http://planes.example.com/logo.png')).toBe('')
    expect(read('javascript:alert(1)')).toBe('')
  })

  it('has a controller test that accepts a phone', () => {
    expect(CONTROLLER_TEST).toMatchObject({ id: 'controller-test', available: true, controller: { phoneProtocol: 'joystick-pipe-v1' } })
    expect(CONTROLLER_TEST.controller?.profile?.slots.A).toBeDefined()
  })
})

it('publishes only web games and no payment settings', async () => {
  const { config, games } = await webCabinetData(resolve('.'))
  expect(games.length).toBeGreaterThan(10)
  expect(games.every(game => game.kind === 'web' && !('exec' in game))).toBe(true)
  expect(games.map(game => game.id)).not.toContain('payment-lab')
  expect(config).not.toHaveProperty('donation')
  expect(config).not.toHaveProperty('webln')
  expect(config.leaderboard.provider).toBe('gamestr')
})
