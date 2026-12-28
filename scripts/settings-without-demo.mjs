import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const NO_DEMO_MS = 3_600_000

/**
 * The installed arcade's own settings with the idle demo put off for an hour.
 *
 * After 20 idle seconds the demo starts moving the menu from game to game. These
 * checks click through the page itself, which does not count as activity, so on a
 * slow runner the menu could move on just before a click and open the wrong game.
 *
 * Returns a path for ARCADE_CONFIG. It is where an installed arcade already looks
 * for its games folder, so nothing else changes.
 */
export async function settingsWithoutDemo(executable, profile) {
  const installed = JSON.parse(await readFile(join(dirname(executable), 'resources', 'arcade.config.json'), 'utf8'))
  const path = join(profile, 'arcade.config.json')
  await mkdir(profile, { recursive: true })
  await writeFile(path, JSON.stringify({ ...installed, attractTimeoutMs: NO_DEMO_MS }))
  return path
}
