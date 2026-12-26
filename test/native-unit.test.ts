import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ run: [] as string[][], spawned: [] as string[][], systemd: true }))
vi.mock('node:child_process', () => ({
  spawnSync: (bin: string, args: string[]) => {
    calls.run.push([bin.split('/').pop()!, ...args])
    return { status: calls.systemd ? 0 : 1 }
  },
  spawn: (bin: string, args: string[]) => {
    calls.spawned.push([bin.split('/').pop()!, ...args])
    return Object.assign(new EventEmitter(), { stdin: null, kill: vi.fn() })
  },
}))

const stop = ['systemctl', '--user', 'stop', 'gamestr-arcade-game']
const stops = () => calls.run.filter(call => call.join() === stop.join()).length

describe('the native game unit', () => {
  const platform = process.platform
  beforeEach(() => {
    vi.resetModules()
    Object.assign(calls, { run: [], spawned: [], systemd: true })
    Object.defineProperty(process, 'platform', { value: 'linux' })
  })
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }) })

  it('is stopped by name, with no game started by this process', async () => {
    const { stopGameUnit } = await import('../src/main/native-spawn')
    stopGameUnit()
    expect(stops()).toBe(1)
  })

  it('is left alone where systemd does not run games', async () => {
    calls.systemd = false
    const { stopGameUnit } = await import('../src/main/native-spawn')
    stopGameUnit()
    expect(stops()).toBe(0)
  })

  it('limits how long a game may take to close', async () => {
    vi.useFakeTimers()
    try {
      const { spawnNative } = await import('../src/main/native-spawn')
      const child = spawnNative('/usr/games/test', ['--ride'])
      const [args] = calls.spawned
      expect(args[0]).toBe('systemd-run')
      expect(args.slice(0, args.indexOf('--'))).toContain('--property=TimeoutStopSec=5')
      expect(args.slice(args.indexOf('--'))).toEqual(['--', '/usr/games/test', '--ride'])
      const before = stops()
      child.kill()
      expect(stops()).toBe(before + 1)
    } finally { vi.useRealTimers() }
  })
})
