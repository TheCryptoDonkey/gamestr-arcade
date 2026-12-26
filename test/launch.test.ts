/**
 * Unit tests for src/main/launch.ts.
 *
 * All Electron / Node side-effects are replaced with fake deps, making these
 * tests runnable on macOS without spawning anything.
 *
 * NOTE: actual AppImage execution is [Linux]-only.  These tests verify the
 * decision/lifecycle logic only.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { Launcher, NATIVE_CRASH_THRESHOLD_MS, NATIVE_CRASH_COOLDOWN_MS } from '../src/main/launch'
import type { LaunchDeps, SpawnHandle } from '../src/main/launch'
import type { Game } from '../src/shared/types'

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeNativeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: 'test-native',
    name: 'Test Native',
    kind: 'appimage',
    exec: '/games/test.AppImage',
    gameId: 'test-native',
    logo: '',
    order: 0,
    ...overrides,
  }
}

function makeWebGame(overrides: Partial<Game> = {}): Game {
  return {
    id: 'test-web',
    name: 'Test Web',
    kind: 'web',
    url: 'https://example.test/game',
    gameId: 'test-web',
    logo: '',
    order: 1,
    ...overrides,
  }
}

interface FakeDepsState {
  hidden: boolean
  shown: boolean
  returned: boolean
  errors: string[]
  loadedUrls: string[]
  webClosed: boolean
  chmodPaths: string[]
  spawnedExecs: string[]
  spawnedEnv?: Record<string, string>
  spawnedPhone?: boolean
  sessionsOpened: number
  sessionsDisposed: number
  killCount: number
  /** Mutable fake clock (ms) backing deps.now() - advance it to test cooldowns. */
  clock: number
  // Control: call these from outside to simulate child events.
  simulateExit: (code: number | null) => void
  simulateError: (err: Error) => void
}

function makeFakeDeps(): { deps: LaunchDeps; state: FakeDepsState } {
  let exitCb: ((code: number | null) => void) | null = null
  let errorCb: ((err: Error) => void) | null = null

  const state: FakeDepsState = {
    hidden: false,
    shown: false,
    returned: false,
    errors: [],
    loadedUrls: [],
    webClosed: false,
    chmodPaths: [],
    spawnedExecs: [],
    sessionsOpened: 0,
    sessionsDisposed: 0,
    killCount: 0,
    clock: 1000,
    simulateExit: (code) => exitCb?.(code),
    simulateError: (err) => errorCb?.(err),
  }

  const spawnHandle: SpawnHandle = {
    onExit: (cb) => { exitCb = cb },
    onError: (cb) => { errorCb = cb },
    kill: () => { state.killCount++ },
  }

  const deps: LaunchDeps = {
    spawn: (exec, _args, env, phone) => {
      state.spawnedExecs.push(exec)
      state.spawnedEnv = env
      state.spawnedPhone = phone
      return spawnHandle
    },
    openSessionData: data => {
      state.sessionsOpened++
      return { env: { [data.env]: '/sessions/new' }, dispose: () => { state.sessionsDisposed++ } }
    },
    chmodExec: async (path) => { state.chmodPaths.push(path) },
    hideShell: () => { state.hidden = true },
    showShell: () => { state.shown = true },
    notifyReturned: () => { state.returned = true },
    notifyError: (msg) => { state.errors.push(msg) },
    loadWeb: (game) => { state.loadedUrls.push(game.url ?? '') },
    closeWeb: () => { state.webClosed = true },
    now: () => state.clock,
  }

  return { deps, state }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Launcher - native AppImage', () => {
  it('chmodExec then spawns and hides the shell', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    // chmodExec is async - wait a microtask tick for the promise chain to run.
    await Promise.resolve()

    expect(state.chmodPaths).toContain('/games/test.AppImage')
    expect(state.spawnedExecs).toContain('/games/test.AppImage')
    expect(state.hidden).toBe(true)
  })

  it('passes the cabinet launch environment to the native game', async () => {
    const { deps, state } = makeFakeDeps()
    new Launcher(deps).launch({ ...makeNativeGame(), launchEnv: { PALLASITE_BOOT_QUERY: 'p1&fullfx=1' } })
    await Promise.resolve()
    expect(state.spawnedEnv).toEqual({ PALLASITE_BOOT_QUERY: 'p1&fullfx=1' })
  })

  it('sends phone input only to a native game that asks for it', async () => {
    for (const [phoneProtocol, expected] of [
      ['joystick-pipe-v1', true], ['gamestr-controller-v1', false], [undefined, false],
    ] as const) {
      const { deps, state } = makeFakeDeps()
      new Launcher(deps).launch(makeNativeGame({ controller: { adapter: 'native', phoneProtocol } }))
      await Promise.resolve()
      expect(state.spawnedPhone).toBe(expected)
    }
  })

  describe('session data', () => {
    const game = () => makeNativeGame({ launchEnv: { MODE: 'booth' }, sessionData: { env: 'TESTGAME_DATA_DIR' } })

    it('gives the game a new folder and clears it on exit', async () => {
      const { deps, state } = makeFakeDeps()
      const launcher = new Launcher(deps)
      launcher.launch(game())
      await Promise.resolve()
      expect(state.spawnedEnv).toEqual({ MODE: 'booth', TESTGAME_DATA_DIR: '/sessions/new' })
      expect(state.sessionsDisposed).toBe(0)
      state.simulateExit(0)
      expect(state.sessionsDisposed).toBe(1)
      launcher.launch(game())
      await Promise.resolve()
      expect(state.sessionsOpened).toBe(2)
    })

    it('clears the folder when the player is sent back to the grid', async () => {
      const { deps, state } = makeFakeDeps()
      const launcher = new Launcher(deps)
      launcher.launch(game())
      await Promise.resolve()
      launcher.forceBack()
      expect(state.sessionsDisposed).toBe(0) // the game may still be writing
      state.simulateExit(null)
      expect(state.sessionsDisposed).toBe(1)
    })

    it('clears the folder when the game fails to start', async () => {
      const failed = makeFakeDeps()
      new Launcher(failed.deps).launch(game())
      await Promise.resolve()
      failed.state.simulateError(new Error('ENOENT'))
      expect(failed.state.sessionsDisposed).toBe(1)

      const threw = makeFakeDeps()
      threw.deps.spawn = () => { throw new Error('bad argument') }
      const launcher = new Launcher(threw.deps)
      launcher.launch(game())
      await Promise.resolve()
      await Promise.resolve()
      expect(threw.state.sessionsDisposed).toBe(1)
      expect(threw.state.errors[0]).toContain('bad argument')
      expect(launcher.isRunning).toBe(false)
    })

    it('does not start the game when no folder can be made', async () => {
      const { deps, state } = makeFakeDeps()
      deps.openSessionData = () => { throw new Error('disk full') }
      const launcher = new Launcher(deps)
      launcher.launch(game())
      await Promise.resolve()
      expect(state.spawnedExecs).toEqual([])
      expect(state.hidden).toBe(false)
      expect(state.errors[0]).toContain('disk full')
      expect(launcher.isRunning).toBe(false)
    })

    it('opens no folder for a launch that is refused', () => {
      const { deps, state } = makeFakeDeps()
      new Launcher(deps).launch({ ...game(), available: false })
      expect(state.sessionsOpened).toBe(0)
    })
  })

  it('shows shell and notifies on exit', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()

    expect(state.shown).toBe(false)
    state.simulateExit(0)
    expect(state.shown).toBe(true)
    expect(state.returned).toBe(true)
  })

  it('shows shell and notifies error on spawn error', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()

    state.simulateError(new Error('ENOENT'))
    expect(state.shown).toBe(true)
    expect(state.errors.length).toBe(1)
    expect(state.errors[0]).toContain('ENOENT')
  })

  it('shows shell and notifies error when chmodExec rejects', async () => {
    const { deps, state } = makeFakeDeps()
    // Override chmodExec to reject.
    deps.chmodExec = async () => { throw new Error('chmod denied') }

    const launcher = new Launcher(deps)
    launcher.launch(makeNativeGame())
    // Two ticks: one for chmodExec promise, one for the .catch() handler.
    await Promise.resolve()
    await Promise.resolve()

    expect(state.errors.length).toBe(1)
    expect(state.errors[0]).toContain('chmod denied')
    expect(state.hidden).toBe(false) // never hid because chmod failed
  })

  it('single-flight: second launch() while running is a no-op', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()
    launcher.launch(makeNativeGame({ exec: '/games/other.AppImage' }))
    await Promise.resolve()

    // Only one spawn happened.
    expect(state.spawnedExecs).toHaveLength(1)
    expect(state.spawnedExecs[0]).toBe('/games/test.AppImage')
  })

  it('allows a second launch after the first game exits', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()
    state.simulateExit(0)

    // After exit the running flag is cleared.
    launcher.launch(makeNativeGame({ exec: '/games/second.AppImage' }))
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(2)
  })

  it('notifies error and does not spawn when exec is missing', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    const started = launcher.launch(makeNativeGame({ exec: undefined }))
    await Promise.resolve()

    expect(started).toBe(false)
    expect(state.spawnedExecs).toHaveLength(0)
    expect(state.errors.length).toBe(1)
    expect(state.errors[0]).toContain('no executable path')
  })
})

describe('Launcher - web game', () => {
  it('refuses scanner-marked unavailable games even through the launch API', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    expect(launcher.launch(makeWebGame({ available: false, availabilityReason: 'Invalid launch URL.' }))).toBe(false)
    expect(state.loadedUrls).toEqual([])
    expect(state.errors.at(-1)).toContain('Invalid launch URL')
  })

  it('calls loadWeb with the game URL', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    const started = launcher.launch(makeWebGame())
    expect(started).toBe(true)
    expect(state.loadedUrls).toContain('https://example.test/game')
  })

  it('back() closes web view, shows shell, and notifies returned', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeWebGame())
    launcher.back()

    expect(state.webClosed).toBe(true)
    expect(state.shown).toBe(true)
    expect(state.returned).toBe(true)
  })

  it('back() is a no-op when no game is running', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.back() // no launch first
    expect(state.webClosed).toBe(false)
    expect(state.returned).toBe(false)
  })

  it('single-flight blocks a second web launch while one is active', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    expect(launcher.launch(makeWebGame())).toBe(true)
    expect(launcher.launch(makeWebGame({ url: 'https://example.test/other' }))).toBe(false)

    expect(state.loadedUrls).toHaveLength(1)
    expect(state.loadedUrls[0]).toBe('https://example.test/game')
  })

  it('allows a second web launch after back()', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeWebGame())
    launcher.back()
    launcher.launch(makeWebGame({ url: 'https://example.test/second' }))

    expect(state.loadedUrls).toHaveLength(2)
  })

  it('notifies error and does not load when url is missing', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    const started = launcher.launch(makeWebGame({ url: undefined }))
    expect(started).toBe(false)
    expect(state.loadedUrls).toHaveLength(0)
    expect(state.errors.length).toBe(1)
    expect(state.errors[0]).toContain('no URL')
  })

  it('recovers when isolated web-session construction throws', () => {
    const { deps, state } = makeFakeDeps()
    deps.loadWeb = () => { throw new Error('unsafe launch origin') }
    const launcher = new Launcher(deps)

    expect(launcher.launch(makeWebGame())).toBe(false)
    expect(state.errors.at(-1)).toContain('unsafe launch origin')
    expect(state.webClosed).toBe(true)

    deps.loadWeb = game => { state.loadedUrls.push(game.url ?? '') }
    expect(launcher.launch(makeWebGame({ url: 'https://example.test/recovered' }))).toBe(true)
  })

  // Fix #1 - did-fail-load must route through back() so running resets.
  // Simulate: main process `did-fail-load` calls back() (the corrected path).
  // Previously the handler bypassed back() and left running=true.
  it('back() after a did-fail-load resets running so a subsequent launch proceeds', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    // Web game launches and load subsequently fails (simulated as did-fail-load
    // calling back() - the corrected index.ts handler).
    launcher.launch(makeWebGame())
    launcher.back() // simulates did-fail-load → launcher.back() path

    // The cabinet must be able to launch again.
    launcher.launch(makeWebGame({ url: 'https://example.test/second' }))
    expect(state.loadedUrls).toHaveLength(2)
    expect(state.loadedUrls[1]).toBe('https://example.test/second')
  })
})

// ── forceBack() ───────────────────────────────────────────────────────────────

describe('Launcher - forceBack()', () => {
  it('is a no-op when nothing is running', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.forceBack()

    expect(state.killCount).toBe(0)
    expect(state.webClosed).toBe(false)
    expect(state.returned).toBe(false)
  })

  it('kills the native child and exit handler returns to grid', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve() // allow chmodExec + spawn to settle

    expect(state.spawnedExecs).toHaveLength(1)

    launcher.forceBack()

    // kill() must have been called on the child handle.
    expect(state.killCount).toBe(1)

    // The exit handler fires when the OS kills the process.
    state.simulateExit(null)

    expect(state.shown).toBe(true)
    expect(state.returned).toBe(true)
  })

  it('killing the native child clears running so a new launch is allowed', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()

    launcher.forceBack()
    state.simulateExit(null) // exit handler clears running

    // A second launch must proceed.
    launcher.launch(makeNativeGame({ exec: '/games/second.AppImage' }))
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(2)
  })

  it('closes web view and returns to grid for a running web game', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeWebGame())
    launcher.forceBack()

    expect(state.webClosed).toBe(true)
    expect(state.shown).toBe(true)
    expect(state.returned).toBe(true)
  })

  it('forceBack on web game clears running so a new launch is allowed', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeWebGame())
    launcher.forceBack()

    launcher.launch(makeWebGame({ url: 'https://example.test/second' }))
    expect(state.loadedUrls).toHaveLength(2)
  })

  it('forceBack is idempotent - second call when not running is silent', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()

    launcher.forceBack()
    state.simulateExit(null)

    // Already back at grid - second forceBack must not throw or double-fire.
    launcher.forceBack()
    expect(state.killCount).toBe(1)
    expect(state.loadedUrls).toHaveLength(0)
  })
})

// ── Native crash-on-launch cooldown ─────────────────────────────────────────────
// A native game (e.g. Pallasite SIGTRAP) that exits abnormally within seconds of
// launch must NOT be relaunchable on the next button press - otherwise a held A
// loops launcher↔crash and strands the operator at a flickering white screen.

describe('Launcher - quit()', () => {
  it('stops a native game and clears its session without touching the window', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)
    launcher.launch(makeNativeGame({ sessionData: { env: 'TESTGAME_DATA_DIR' } }))
    await Promise.resolve()
    launcher.quit()
    expect(state.killCount).toBe(1)
    state.simulateExit(null)
    expect(state.sessionsDisposed).toBe(1)
    expect(state).toMatchObject({ shown: false, returned: false, errors: [] })
  })

  it('does nothing on the grid or during a web game', () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)
    launcher.quit()
    launcher.launch(makeWebGame())
    launcher.quit()
    expect(state).toMatchObject({ killCount: 0, webClosed: false, shown: false, returned: false })
  })
})

describe('Launcher - native crash cooldown', () => {
  it('a fast abnormal exit is reported as a crash, not a normal return', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()

    // Crash: exit with a signal (null code) almost immediately.
    state.clock += 200
    state.simulateExit(null)

    expect(state.shown).toBe(true)        // grid always restored
    expect(state.returned).toBe(false)    // not a normal return
    expect(state.errors.length).toBe(1)
    expect(state.errors[0]).toContain('crashed on launch')
  })

  it('blocks relaunching the crashed game during the cooldown', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    expect(launcher.launch(makeNativeGame())).toBe(true)
    await Promise.resolve()
    state.clock += 200
    state.simulateExit(null) // crash

    // Held button retries within the cooldown → dropped, no new spawn.
    state.clock += NATIVE_CRASH_COOLDOWN_MS - 1
    expect(launcher.launch(makeNativeGame())).toBe(false)
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(1)
  })

  it('still lets a DIFFERENT game launch during a crash cooldown', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()
    state.clock += 200
    state.simulateExit(null) // crash

    launcher.launch(makeNativeGame({ id: 'other', exec: '/games/other.AppImage' }))
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(2)
  })

  it('allows the crashed game to relaunch after the cooldown elapses', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()
    state.clock += 200
    state.simulateExit(null) // crash

    state.clock += NATIVE_CRASH_COOLDOWN_MS + 1 // cooldown expired
    launcher.launch(makeNativeGame())
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(2)
  })

  it('a slow exit (past the crash window) is a normal return, no cooldown', async () => {
    const { deps, state } = makeFakeDeps()
    const launcher = new Launcher(deps)

    launcher.launch(makeNativeGame())
    await Promise.resolve()
    // Played for a while, then exited via a signal (e.g. user closed it).
    state.clock += NATIVE_CRASH_THRESHOLD_MS + 1
    state.simulateExit(null)

    expect(state.returned).toBe(true)
    expect(state.errors).toHaveLength(0)

    // Not on cooldown - immediate relaunch proceeds.
    launcher.launch(makeNativeGame())
    await Promise.resolve()
    expect(state.spawnedExecs).toHaveLength(2)
  })
})
