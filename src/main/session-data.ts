import { cpSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { GameSessionData } from '../shared/types'

/**
 * Environment names a manifest may ask the cabinet to fill in. The manifest
 * picks the name and the cabinet picks the value, so the pattern keeps loader,
 * PATH and HOME variables out of reach.
 */
export const SESSION_DATA_ENV = /^[A-Z][A-Z0-9_]{0,55}_DATA_DIR$/

/** Optional folder beside game.json, copied into every new session. */
export const SESSION_DATA_SEED = 'session-data'

export interface SessionData {
  env: Record<string, string>
  /** Delete the session's folder. Never throws. Safe to call twice. */
  dispose(): void
}

/**
 * Gives a native game a new data folder for each session, so one player's
 * sign-in and settings are gone before the next player starts.
 *
 * The folder sits under the arcade's own profile. A native game runs in a
 * separate systemd unit, which may not share the arcade's temporary directory.
 */
export class SessionDataStore {
  constructor(private readonly root: string) {}

  /** Remove folders left behind by a crash or power cut. Run before any launch. */
  sweep(): void {
    this.remove(this.root)
  }

  open(data: GameSessionData): SessionData {
    if (!SESSION_DATA_ENV.test(data.env)) throw new Error('The session data setting is invalid.')
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const directory = mkdtempSync(join(this.root, 'session-'))
    try {
      if (data.seed) {
        cpSync(data.seed, directory, {
          recursive: true,
          filter: source => {
            const info = lstatSync(source)
            if (!info.isFile() && !info.isDirectory()) throw new Error('The session data folder contains an unsupported file.')
            return true
          },
        })
      }
    } catch (error) {
      this.remove(directory)
      throw error
    }
    return { env: { [data.env]: directory }, dispose: () => this.remove(directory) }
  }

  private remove(directory: string): void {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch (error) {
      console.error(`[arcade] could not clear session data: ${String(error)}`)
    }
  }
}
