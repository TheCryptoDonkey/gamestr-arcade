import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArcadeConfig } from '../src/shared/types'

/** The arcade settings the web cabinet page loads. Named one by one: a booth's settings can hold a wallet connection. */
export async function webCabinetConfig(projectRoot: string): Promise<ArcadeConfig> {
  const settings = JSON.parse(await readFile(join(projectRoot, 'arcade.config.json'), 'utf8'))
  return {
    gamesDir: 'games',
    kiosk: false,
    theme: settings.theme,
    attractTimeoutMs: settings.attractTimeoutMs,
    leaderboard: settings.leaderboard,
    controllerRelay: settings.controllerRelay,
  }
}
