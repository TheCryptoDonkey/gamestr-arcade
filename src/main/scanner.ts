import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { manifestFields, sessionDataEnv, validWebUrl } from '../shared/game-manifest'
import { SESSION_DATA_SEED } from './session-data'
import type { Game } from '../shared/types'

const APPIMAGE_RE = /\.AppImage$/i

async function firstAppImage(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir)
  const hit = entries.find(e => APPIMAGE_RE.test(e))
  return hit ? join(dir, hit) : undefined
}

async function readJson(path: string): Promise<Record<string, any> | null> {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true } catch { return false }
}

async function firstExisting(dir: string, names: readonly string[]): Promise<string | undefined> {
  for (const name of names) {
    const path = join(dir, name)
    if (await exists(path)) return path
  }
  return undefined
}

export type LogoResolver = (g: { slug: string; appImagePath?: string; siblingLogo?: string; logoUrl?: string; gameUrl?: string }) => Promise<string>
export type HeroResolver = (g: { heroUrl?: string; gameUrl?: string }) => Promise<string | null>
const passthroughLogo: LogoResolver = async g => g.siblingLogo ?? ''
const noHero: HeroResolver = async () => null

export async function scanGames(
  gamesDir: string,
  resolveLogo: LogoResolver = passthroughLogo,
  resolveHero: HeroResolver = noHero,
): Promise<Game[]> {
  let entries: string[] = []
  try { entries = await readdir(gamesDir) } catch { return [] }
  const games: Game[] = []
  const windows = process.platform === 'win32'

  for (const entry of entries) {
    const full = join(gamesDir, entry)
    const info = await stat(full).catch(() => null)
    if (!info) continue

    // Loose top-level *.AppImage → native game, slug from filename.
    if (!windows && info.isFile() && APPIMAGE_RE.test(entry)) {
      const slug = entry.replace(APPIMAGE_RE, '')
      games.push(await buildGame(slug, gamesDir, { kind: 'appimage', exec: full }, null, resolveLogo, resolveHero, undefined))
      continue
    }
    if (!info.isDirectory()) continue

    const meta = await readJson(join(full, 'game.json'))
    const appImage = windows ? undefined : await firstAppImage(full)
    // Precedence: a present local AppImage wins; a declared web URL is the
    // graceful fallback when an optional native build has not been installed.
    const exec = typeof meta?.exec === 'string' ? meta.exec : undefined
    const execPath = !appImage && exec && (!windows || /\.exe$/i.test(exec))
      ? isAbsolute(exec) ? exec : join(full, exec)
      : undefined
    if (appImage) {
      games.push(await buildGame(entry, full, { kind: 'appimage', exec: appImage }, meta, resolveLogo, resolveHero, appImage))
    } else if (execPath && await exists(execPath)) {
      games.push(await buildGame(entry, full, { kind: 'appimage', exec: execPath }, meta, resolveLogo, resolveHero, execPath))
    } else if (meta?.url) {
      games.push(await buildGame(entry, full, { kind: 'web', url: meta.url }, meta, resolveLogo, resolveHero, undefined))
    } else if (execPath) {
      // Keep exec-only manifests visible so operators get a concrete readiness
      // diagnosis instead of a silently missing catalogue tile.
      games.push(await buildGame(entry, full, { kind: 'appimage', exec: execPath }, meta, resolveLogo, resolveHero, execPath))
    } // else: neither AppImage, exec, nor url → skip (empty/placeholder folder)
  }
  return games.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
}

export async function buildGame(
  slug: string, dir: string,
  launch: { kind: 'appimage'; exec: string } | { kind: 'web'; url: string },
  meta: Record<string, any> | null,
  resolveLogo: LogoResolver,
  resolveHero: HeroResolver,
  appImagePath?: string
): Promise<Game> {
  const siblingLogo = await firstExisting(dir, ['logo.png', 'logo.webp', 'logo.jpg', 'logo.jpeg', 'logo.svg'])
  const siblingHero = await firstExisting(dir, ['hero.mp4', 'hero.webm', 'hero.webp', 'hero.png', 'hero.jpg', 'hero.jpeg'])

  // game.json optional art URLs.
  const logoUrl: string | undefined = meta?.logoUrl
  const heroUrl: string | undefined = meta?.heroUrl
  // The game's web URL - used for page-derived art (og:image, favicons).
  const gameUrl: string | undefined = launch.kind === 'web' ? launch.url : meta?.url

  // Sibling hero wins; otherwise try resolveHero (heroUrl / og:image derivation).
  const hero = siblingHero ?? (await resolveHero({ heroUrl, gameUrl })) ?? undefined

  const sessionEnv = sessionDataEnv(meta, launch.kind)
  const sessionSeed = join(dir, SESSION_DATA_SEED)

  const installed = launch.kind === 'appimage' ? await exists(launch.exec) : validWebUrl(launch.url)
  // An unusable name blocks the tile. Ignoring it would keep one player's data for the next.
  const available = installed && sessionEnv !== null
  const availabilityReason = available
    ? undefined
    : launch.kind === 'appimage'
      ? installed ? 'Session data setting is invalid.' : 'Native game file is missing.'
      : 'Game URL is invalid.'

  return {
    id: slug,
    ...launch,
    ...manifestFields(slug, meta, launch.kind),
    sessionData: sessionEnv ? { env: sessionEnv, seed: (await exists(sessionSeed)) ? sessionSeed : undefined } : undefined,
    // `textLogo: true` opts out of icon art entirely so the shell renders its neon
    // text wordmark (and the filmstrip a monogram) - used for games whose only art
    // is a backdrop, not a clean cut-out logo.
    logo: meta?.textLogo === true ? '' : await resolveLogo({ slug, appImagePath, siblingLogo, logoUrl, gameUrl }),
    hero,
    sounds: { music: (await exists(join(dir, 'music.ogg'))) ? join(dir, 'music.ogg') : undefined,
              voice: (await exists(join(dir, 'voice.ogg'))) ? join(dir, 'voice.ogg') : undefined },
    available,
    availabilityReason,
  }
}
