import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanGames } from '../src/main/scanner'
import { FRAY_GAMES, MAX_TILE_BYTES, tileFromManifest } from '../src/web/cabinet/tiles'
import { webCabinetConfig } from '../tools/web-cabinet-data'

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
    ['{"name":"Planes","url":"https://planes.example.com/"}', 'The tile needs an exec. Web games do not run here.'],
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

  it('shows the Fray games and nothing else', async () => {
    const listed = await readdir(resolve('src/web/cabinet/games'))
    expect(FRAY_GAMES.map(game => game.id).sort()).toEqual(listed.sort())
    expect(FRAY_GAMES.every(game => game.kind === 'appimage' && game.available)).toBe(true)
  })

  it.each(['pecking-order', 'stampede', 'cluster-flock'])('gives %s its own picture and colour', id => {
    const game = FRAY_GAMES.find(each => each.id === id)
    // A small picture is built into the page instead of being a file.
    expect(game?.logo).toMatch(/\/logo\.|^data:image\/svg/)
    expect(FRAY_GAMES.filter(each => each.logo === game?.logo)).toHaveLength(1)
    expect(game?.hero).toMatch(/\/hero\./)
    expect(FRAY_GAMES.filter(each => each.hero === game?.hero)).toHaveLength(1)
    expect(game?.accent).toMatch(/^#[0-9a-f]{6}$/)
  })

  it.each(['pecking-order', 'stampede', 'cluster-flock'])('gives %s its phone layout', id => {
    const game = FRAY_GAMES.find(each => each.id === id)
    expect(game?.controller).toMatchObject({ phoneProtocol: 'joystick-pipe-v1', profile: { name: game?.name } })
  })

  // --ride first asks about training, in a menu the game never sends to the phone.
  it('starts Pecking Order straight into a match, so a phone alone can play', () => {
    expect(FRAY_GAMES.find(each => each.id === 'pecking-order')?.args).toEqual(['--skirmish'])
  })
})

it('publishes no payment settings', async () => {
  const config = await webCabinetConfig(resolve('.'))
  expect(config).not.toHaveProperty('donation')
  expect(config).not.toHaveProperty('webln')
  expect(config.leaderboard.provider).toBe('gamestr')
})

it.each([
  ['gamestr', ['build:web', 'build:web:cabinet', 'validate:web']],
  ['600', ['build:web', 'validate:web']],
])('publishing the %s site builds the right pages', async (edition, scripts) => {
  const root = await mkdtemp(join(tmpdir(), 'web-deploy-'))
  try {
    const log = join(root, 'npm.log')
    // Pretend commands, so nothing is built or uploaded.
    for (const [name, body] of [['npm', `echo "$2" >> '${log}'`], ['git', '[ "$1" = status ] || echo abc123'], ['ssh', ':'], ['rsync', ':']]) {
      await writeFile(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    }
    execFileSync('bash', [resolve('scripts/deploy-web.sh')], {
      env: { PATH: `${root}:${process.env.PATH}`, GAMESTR_WEB_EDITION: edition, GAMESTR_WEB_OUT_DIR: root },
    })
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(scripts)
  } finally { await rm(root, { recursive: true, force: true }) }
})
