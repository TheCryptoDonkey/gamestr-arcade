import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const script = join(import.meta.dirname, '../scripts/validate-manifests.mjs')

it('checks the phone settings of native games', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gamestr-manifests-'))
  try {
    const profile = { version: 1, name: 'GAME', slots: { joyL: { mode: 'xy', label: 'MOVE' }, A: { label: 'JUMP' } } }
    const validate = async (manifest: object, controller: object) => {
      await mkdir(join(root, 'tile'), { recursive: true })
      await writeFile(join(root, 'tile', 'game.json'), JSON.stringify({
        manifestVersion: 2, name: 'Test game', gameId: 'test-game', ...manifest,
        controller: { adapter: 'native', phoneProtocol: 'joystick-pipe-v1', ...controller },
      }))
      const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
      return { ok: result.status === 0, output: result.stdout + result.stderr }
    }
    expect(await validate({ exec: 'game' }, { profile })).toEqual({ ok: true, output: 'Validated 1 manifest v2 file.\n' })
    expect((await validate({ exec: 'game' }, { profile: { version: 9 } })).output).toContain('invalid or oversized')
    expect((await validate({ url: 'https://example.test/' }, {})).output).toContain("must have required property 'exec'")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
