import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureExecutable } from '../src/main/executable'

const posix = process.platform !== 'win32'

describe.skipIf(!posix)('ensureExecutable', () => {
  const withFile = async (mode: number, check: (path: string) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), 'gamestr-exec-'))
    try {
      const path = join(dir, 'game')
      await writeFile(path, '')
      await chmod(path, mode)
      await check(path)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const modeOf = async (path: string) => (await stat(path)).mode & 0o777

  it('restores a missing execute bit', () => withFile(0o644, async path => {
    await ensureExecutable(path, 'linux')
    expect(await modeOf(path)).toBe(0o755)
  }))

  it('leaves an executable file as it is', () => withFile(0o700, async path => {
    await ensureExecutable(path, 'linux')
    expect(await modeOf(path)).toBe(0o700)
  }))

  // Root can change any mode, so this only proves something as a normal user.
  it.skipIf(process.getuid?.() === 0)('accepts a system binary it may not change', async () => {
    await expect(chmod('/usr/bin/env', 0o755)).rejects.toThrow()
    await expect(ensureExecutable('/usr/bin/env', 'linux')).resolves.toBeUndefined()
  })

  it('reports a missing file', async () => {
    await expect(ensureExecutable('/nonexistent/game', 'linux')).rejects.toThrow('ENOENT')
  })

  it('changes nothing on Windows', () => withFile(0o644, async path => {
    await ensureExecutable(path, 'win32')
    expect(await modeOf(path)).toBe(0o644)
  }))
})
