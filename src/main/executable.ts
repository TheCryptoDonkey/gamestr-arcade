import { access, chmod, constants } from 'node:fs/promises'

/**
 * Make sure this user can run `path`.
 *
 * A game copied into the games folder may have lost its execute bit, so it is
 * restored. A game installed by a system package is owned by root and already
 * executable. chmod would be refused there, so it is only tried when needed.
 */
export async function ensureExecutable(path: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'win32') return
  try {
    await access(path, constants.X_OK)
  } catch {
    await chmod(path, 0o755)
  }
}
