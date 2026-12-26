import { spawn as nodeSpawn, spawnSync, type StdioOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Writable } from 'node:stream'
import type { SpawnHandle } from './launch'
import { PHONE_PIPE_ENV } from './phone-pipe'

/** A running native game. `stdin` is set only for a game that takes phone frames. */
export interface NativeProcess extends SpawnHandle {
  stdin: Writable | null
}

/** Transient systemd unit name for the currently-running native game (one at a time). */
const GAME_UNIT = 'gamestr-arcade-game'

/** Resolve a system binary to an absolute path. The electron main launched from a
 *  FUSE-mounted AppImage can inherit an EMPTY $PATH, so `spawn('systemd-run', …)`
 *  fails ENOENT. Fall back to the bare name if it's not in the usual dirs. */
function findBin(name: string): string {
  for (const dir of ['/usr/bin', '/bin', '/usr/local/bin', '/sbin', '/usr/sbin']) {
    if (existsSync(`${dir}/${name}`)) return `${dir}/${name}`
  }
  return name
}
const SYSTEMD_RUN = findBin('systemd-run')
const SYSTEMCTL = findBin('systemctl')

/** Env for systemd-run / systemctl --user. The electron main from a FUSE-mounted
 *  AppImage may have no XDG_RUNTIME_DIR (needed to reach the user bus) and no PATH
 *  - derive sane values so `--user` works regardless of how we were launched. */
function systemdEnv(): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000
  return {
    ...process.env,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  }
}

let _hasSystemdRun: boolean | undefined
/** True when native games should launch via `systemd-run --user` (Linux + systemd present). */
function hasSystemdRun(): boolean {
  if (_hasSystemdRun === undefined) {
    try {
      _hasSystemdRun =
        process.platform === 'linux' &&
        spawnSync(SYSTEMD_RUN, ['--version'], { stdio: 'ignore', env: systemdEnv() }).status === 0
    } catch {
      _hasSystemdRun = false
    }
  }
  return _hasSystemdRun
}

/**
 * Stop the game's unit and wait until it has gone. The user manager owns the
 * unit, so a game outlives an arcade that quits, crashes or is restarted.
 */
export function stopGameUnit(): void {
  if (!hasSystemdRun()) return
  try { spawnSync(SYSTEMCTL, ['--user', 'stop', GAME_UNIT], { stdio: 'ignore', env: systemdEnv() }) } catch { /* ignore */ }
}

/** Start a native game. `phone` gives it a standard input for phone frames. */
export function spawnNative(
  exec: string, args: string[] = [], launchEnv: Record<string, string> = {}, phone = false,
): NativeProcess {
  // Launch native games via the systemd USER MANAGER, not as a child of this
  // Electron process. Spawned as our child, an Electron-based game (e.g.
  // Pallasite) cannot start its own Chromium subprocesses - controller-ws,
  // zygote, GPU and the network service all fail ("GPU process isn't usable",
  // "Failed to send … to zygote"). The manager gives the game its own clean
  // session/cgroup, where it launches normally. A plain (non-detached) spawn is
  // the fallback when systemd-run isn't available (non-systemd hosts / dev).
  const useUnit = hasSystemdRun()
  const env = systemdEnv()
  const extraEnv = phone ? { ...launchEnv, ...PHONE_PIPE_ENV } : launchEnv
  // --pipe hands the unit our output as well as our input. Nothing here reads a
  // game's output, so an unread pipe would fill and stop the game: pass ours on.
  const stdio: StdioOptions = phone ? ['pipe', 'inherit', 'inherit'] : 'pipe'
  // AppImage games (e.g. Pallasite) run from a FUSE squashfs mount by default.
  // Under the transient unit that mount becomes unusable when Electron's
  // network-service child re-execs `/proc/self/exe`, faulting the mmap'd
  // squashfs → SIGBUS core dump (confirmed via coredumpctl: the crashed process
  // was `/tmp/.mount_Pallas*/pallasite-desktop`). APPIMAGE_EXTRACT_AND_RUN makes
  // the AppImage extract to real files and run those - no FUSE mount to lose, and
  // `/proc/self/exe` re-exec works. The unit inherits the systemd *manager* env,
  // not ours, so it must be injected with `--setenv`, not via the `env` below.
  let child: ReturnType<typeof nodeSpawn>
  if (useUnit) {
    // Clear any leftover unit from a prior game before reusing the name.
    stopGameUnit()
    try { spawnSync(SYSTEMCTL, ['--user', 'reset-failed', GAME_UNIT], { stdio: 'ignore', env }) } catch { /* ignore */ }
    // --wait keeps systemd-run (our tracked child) alive until the game exits,
    // so onExit fires at the right time; --collect garbage-collects the unit.
    child = nodeSpawn(
      SYSTEMD_RUN,
      [
        '--user', '--wait', '--collect', '--quiet', ...(phone ? ['--pipe'] : []),
        // A game that ignores the stop is killed well inside the 10 s the arcade's
        // own service has to close. The usual default is 90 s.
        '--property=TimeoutStopSec=5',
        '--setenv=APPIMAGE_EXTRACT_AND_RUN=1',
        ...Object.entries(extraEnv).map(([key, value]) => `--setenv=${key}=${value}`),
        '--unit', GAME_UNIT, '--', exec, ...args,
      ],
      { detached: false, env, stdio },
    )
  } else if (process.platform === 'win32') {
    child = nodeSpawn(exec, args, { cwd: dirname(exec), detached: false, stdio, env: { ...process.env, ...extraEnv } })
  } else {
    child = nodeSpawn(exec, args, { detached: false, stdio, env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1', ...extraEnv } })
  }
  let killTimer: ReturnType<typeof setTimeout> | null = null
  return {
    stdin: phone ? child.stdin : null,
    onExit(cb) {
      child.on('exit', (code) => {
        if (killTimer !== null) {
          clearTimeout(killTimer)
          killTimer = null
        }
        cb(code)
      })
    },
    onError(cb) {
      child.on('error', (err) => cb(err))
    },
    kill() {
      // Stopping the unit is authoritative (it tears down the game's whole
      // cgroup); also signal systemd-run/the child so it unwinds promptly.
      if (useUnit) stopGameUnit()
      child.kill('SIGTERM')
      killTimer = setTimeout(() => {
        child.kill('SIGKILL')
        killTimer = null
      }, 3000)
    },
  }
}
