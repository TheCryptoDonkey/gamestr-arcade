import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// systemd-run is covered on a real Linux user session. This is the plain child path.
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  spawnSync: () => ({ status: 1 }),
}))
const { spawnNative } = await import('../src/main/native-spawn')
const { PhonePipe } = await import('../src/main/phone-pipe')

describe('spawnNative', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'gamestr-spawn-')) })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  async function game(source: string): Promise<{ args: string[]; out: string }> {
    const script = join(dir, 'game.cjs')
    await writeFile(script, source)
    return { args: [script], out: join(dir, 'out') }
  }

  it('gives a phone game its input and environment, and reports its exit code', async () => {
    const { args, out } = await game(`
      const chunks = []
      process.stdin.on('data', chunk => {
        chunks.push(...chunk)
        if (chunks.length < 6) return
        require('node:fs').writeFileSync(process.env.OUT, JSON.stringify([process.env.JOYSTICK_PIPE, chunks.slice(0, 6)]))
        process.exit(7)
      })`)
    const child = spawnNative(process.execPath, args, { OUT: out }, true)
    const code = new Promise(resolve => child.onExit(resolve))
    const pipe = new PhonePipe(child.stdin!)
    pipe.update({ connected: true, axes: [1, 0, 0, 0], buttons: Array(17).fill(false) })
    expect(await code).toBe(7)
    pipe.close()
    expect(JSON.parse(await readFile(out, 'utf8'))).toEqual(['1', [127, 0, 0, 0, 0, 1]])
  })

  it('leaves other native games without phone input', async () => {
    const { args, out } = await game(`require('node:fs').writeFileSync(process.env.OUT, String(process.env.JOYSTICK_PIPE))`)
    const child = spawnNative(process.execPath, args, { OUT: out })
    expect(child.stdin).toBeNull()
    expect(await new Promise(resolve => child.onExit(resolve))).toBe(0)
    expect(await readFile(out, 'utf8')).toBe('undefined')
  })
})
