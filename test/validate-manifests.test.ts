import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const script = join(import.meta.dirname, '../scripts/validate-manifests.mjs')

async function withValidator(run: (validate: (manifest: object) => Promise<{ ok: boolean; output: string }>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gamestr-manifests-'))
  try {
    await mkdir(join(root, 'tile'))
    await run(async manifest => {
      await writeFile(join(root, 'tile', 'game.json'), JSON.stringify({ manifestVersion: 2, name: 'Test game', gameId: 'test-game', ...manifest }))
      const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
      return { ok: result.status === 0, output: result.stdout + result.stderr }
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
const passed = { ok: true, output: 'Validated 1 manifest v2 file.\n' }

it('checks the phone settings of native games', () => withValidator(async validate => {
  const profile = { version: 1, name: 'GAME', slots: { joyL: { mode: 'xy', label: 'MOVE' }, A: { label: 'JUMP' } } }
  const controller = { adapter: 'native', phoneProtocol: 'joystick-pipe-v1' }
  expect(await validate({ exec: 'game', controller: { ...controller, profile } })).toEqual(passed)
  expect((await validate({ exec: 'game', controller: { ...controller, profile: { version: 9 } } })).output).toContain('invalid or oversized')
  expect((await validate({ url: 'https://example.test/', controller })).output).toContain("must have required property 'exec'")
}))

it('checks the public rooms of native games', () => withValidator(async validate => {
  const publicRooms = { kind: 31234, topic: 'test-public-rooms', relays: ['wss://relay.test'], joinArgs: ['--join'] }
  expect(await validate({ exec: 'game', publicRooms })).toEqual(passed)
  for (const change of [{ kind: 1 }, { relays: ['ws://relay.test'] }, { joinArgs: [] }, { extra: true }]) {
    expect((await validate({ exec: 'game', publicRooms: { ...publicRooms, ...change } })).ok).toBe(false)
  }
  expect((await validate({ url: 'https://example.test/', publicRooms })).output).toContain('must have property exec when property publicRooms is present')
}))
