import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionDataStore } from '../src/main/session-data'

const env = 'TESTGAME_DATA_DIR'
let work: string
let root: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'gamestr-session-'))
  root = join(work, 'sessions')
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

describe('SessionDataStore', () => {
  it('starts each session empty and leaves nothing behind', () => {
    const store = new SessionDataStore(root)
    const first = store.open({ env })
    writeFileSync(join(first.env[env], 'identity.key'), 'player one')
    first.dispose()
    first.dispose()
    expect(existsSync(first.env[env])).toBe(false)

    const second = store.open({ env })
    expect(second.env[env]).not.toBe(first.env[env])
    expect(readdirSync(second.env[env])).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('keeps the folder private to the cabinet user', () => {
    const session = new SessionDataStore(root).open({ env })
    expect(statSync(root).mode & 0o777).toBe(0o700)
    expect(statSync(session.env[env]).mode & 0o777).toBe(0o700)
  })

  it('copies the starting files without changing them', () => {
    const seed = join(work, 'session-data')
    mkdirSync(join(seed, 'nested'), { recursive: true })
    writeFileSync(join(seed, 'settings.json'), '{"fullscreen":true}')
    writeFileSync(join(seed, 'nested', 'keys.txt'), 'A')
    const session = new SessionDataStore(root).open({ env, seed })
    const copy = join(session.env[env], 'settings.json')
    expect(readFileSync(copy, 'utf8')).toBe('{"fullscreen":true}')
    expect(readFileSync(join(session.env[env], 'nested', 'keys.txt'), 'utf8')).toBe('A')
    writeFileSync(copy, 'changed')
    session.dispose()
    expect(readFileSync(join(seed, 'settings.json'), 'utf8')).toBe('{"fullscreen":true}')
  })

  it.skipIf(process.platform === 'win32')('refuses a link in the starting files and removes the partial copy', () => {
    const seed = join(work, 'session-data')
    mkdirSync(seed)
    symlinkSync('/etc/hosts', join(seed, 'settings.json'))
    expect(() => new SessionDataStore(root).open({ env, seed })).toThrow('unsupported file')
    expect(readdirSync(root)).toEqual([])
  })

  it('clears sessions left by a power cut', () => {
    const left = new SessionDataStore(root).open({ env })
    const store = new SessionDataStore(root)
    store.sweep()
    expect(existsSync(left.env[env])).toBe(false)
    expect(existsSync(store.open({ env }).env[env])).toBe(true)
  })

  it('refuses a variable the cabinet does not allow', () => {
    expect(() => new SessionDataStore(root).open({ env: 'LD_PRELOAD' })).toThrow('invalid')
    expect(existsSync(root)).toBe(false)
  })
})
