import { controllerProfileFromGameDefinition, isControllerSpec } from '@forgesworn/joystick-protocol'
import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { SESSION_DATA_ENV, SESSION_DATA_SEED } from './session-data'
import type {
  Game,
  GameCapabilities,
  GameControllerContract,
  GameInputMode,
  GameInputAdapter,
  GameNetworkMode,
  GameRewardRules,
  GameRooms,
} from '../shared/types'

const APPIMAGE_RE = /\.AppImage$/i

function prettify(slug: string): string {
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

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

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = Array.from(new Set(value.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean)))
  return out.length ? out : undefined
}

const INPUT_MODES = new Set<GameInputMode>(['gamepad', 'keyboard', 'pointer', 'touch'])
function inputModes(value: unknown): GameInputMode[] | undefined {
  const values = stringArray(value)?.filter((v): v is GameInputMode => INPUT_MODES.has(v as GameInputMode))
  return values?.length ? values : undefined
}

const INPUT_ADAPTERS = new Set<GameInputAdapter>(['native', 'keyboard', 'pointer', 'hybrid'])
function controllerContract(value: unknown, definition: unknown, kind: Game['kind']): GameControllerContract | undefined {
  if (typeof value !== 'object' || !value) return undefined
  const raw = value as Record<string, unknown>
  if (!INPUT_ADAPTERS.has(raw.adapter as GameInputAdapter)) return undefined
  const result: GameControllerContract = { adapter: raw.adapter as GameInputAdapter }
  if(raw.phoneProtocol === 'gamestr-controller-v1')result.phoneProtocol=raw.phoneProtocol
  let profile=controllerProfileFromGameDefinition(definition)
  if(kind === 'appimage' && raw.phoneProtocol === 'joystick-pipe-v1') {
    result.phoneProtocol=raw.phoneProtocol
    // The portable reader above needs a web address, which a native game may not have.
    if(isControllerSpec(raw.profile))profile=raw.profile
  }
  if(profile)result.profile=profile
  if (typeof raw.certification !== 'object' || !raw.certification) return result
  const cert = raw.certification as Record<string, unknown>
  const hardware = stringArray(cert.hardware)
  const profiles = stringArray(cert.profiles)?.filter((profile): profile is 'standard' | 'linux-hat' =>
    profile === 'standard' || profile === 'linux-hat')
  if ((cert.level === 'desk' || cert.level === 'hardware')
    && typeof cert.testedAt === 'string'
    && hardware?.length
    && profiles?.length
    && typeof cert.gameRevision === 'string'
    && cert.gameRevision.trim()) {
    result.certification = {
      level: cert.level,
      testedAt: cert.testedAt,
      hardware,
      profiles,
      gameRevision: cert.gameRevision.trim(),
      notes: typeof cert.notes === 'string' ? cert.notes.trim() || undefined : undefined,
    }
  }
  return result
}

function publicRooms(value: unknown): GameRooms | undefined {
  if (typeof value !== 'object' || !value) return undefined
  const { kind, topic, relays, joinArgs } = value as Record<string, unknown>
  const strings = (list: unknown, max: number): list is string[] =>
    Array.isArray(list) && list.length > 0 && list.length <= max && list.every(item => typeof item === 'string' && item)
  if (!Number.isInteger(kind) || (kind as number) < 30000 || (kind as number) > 39999
    || typeof topic !== 'string' || !topic || topic.length > 64
    || !strings(relays, 8) || !strings(joinArgs, 32)
    || !relays.every(url => /^(wss:\/\/|ws:\/\/(localhost|127\.0\.0\.1)[:/])/.test(url) && URL.canParse(url))) return undefined
  return { kind: kind as number, topic, relays: [...new Set(relays)], joinArgs }
}

function networkMode(value: unknown, kind: Game['kind']): GameNetworkMode {
  if (value === 'required' || value === 'optional' || value === 'offline') return value
  return kind === 'web' ? 'required' : 'optional'
}

function capabilities(value: unknown): GameCapabilities | undefined {
  if (typeof value !== 'object' || !value) return undefined
  const o = value as Record<string, unknown>
  const result: GameCapabilities = {}
  for (const key of ['nostrSign', 'walletPay', 'persistentStorage', 'externalNavigation'] as const) {
    if (typeof o[key] === 'boolean') result[key] = o[key]
  }
  return Object.keys(result).length ? result : undefined
}

function rewardRules(value: unknown): GameRewardRules | undefined {
  if (typeof value !== 'object' || !value) return undefined
  const o = value as Record<string, unknown>
  if (typeof o.enabled !== 'boolean') return undefined
  return { enabled: o.enabled, label: typeof o.label === 'string' ? o.label.trim() || undefined : undefined }
}

function playerRange(value: unknown): { min: number; max: number } | undefined {
  if (typeof value !== 'object' || !value) return undefined
  const o = value as Record<string, unknown>
  const min = Number(o.min)
  const max = Number(o.max)
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min || max > 64) return undefined
  return { min, max }
}

function normaliseOrigins(value: unknown): string[] | undefined {
  const out: string[] = []
  for (const raw of stringArray(value) ?? []) {
    try {
      const url = new URL(raw)
      if (validWebUrl(url.href)) out.push(url.origin)
    } catch { /* invalid origin → omit */ }
  }
  const unique = Array.from(new Set(out))
  return unique.length ? unique : undefined
}

function validWebUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.username || url.password) return false
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:'
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  } catch {
    return false
  }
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

  const gameId = meta?.gameId ?? slug

  // Sibling hero wins; otherwise try resolveHero (heroUrl / og:image derivation).
  const hero = siblingHero ?? (await resolveHero({ heroUrl, gameUrl })) ?? undefined

  const sessionEnv = launch.kind === 'appimage' ? meta?.sessionDataEnv : undefined
  // An unusable name blocks the tile. Ignoring it would keep one player's data for the next.
  const sessionEnvValid = sessionEnv === undefined || (typeof sessionEnv === 'string' && SESSION_DATA_ENV.test(sessionEnv))
  const sessionSeed = join(dir, SESSION_DATA_SEED)

  const installed = launch.kind === 'appimage' ? await exists(launch.exec) : validWebUrl(launch.url)
  const available = installed && sessionEnvValid
  const availabilityReason = available
    ? undefined
    : launch.kind === 'appimage'
      ? installed ? 'Session data setting is invalid.' : 'Native game file is missing.'
      : 'Game URL is invalid.'

  const sessionMinutes = Number(meta?.sessionMinutes)
  const manifestVersion = Number(meta?.manifestVersion)

  return {
    id: slug,
    name: meta?.name ?? prettify(slug),
    tagline: meta?.tagline,
    ...launch,
    args: Array.isArray(meta?.args) ? (meta.args as unknown[]).map(String) : undefined,
    sessionData: sessionEnv !== undefined && sessionEnvValid
      ? { env: sessionEnv, seed: (await exists(sessionSeed)) ? sessionSeed : undefined }
      : undefined,
    publicRooms: launch.kind === 'appimage' ? publicRooms(meta?.publicRooms) : undefined,
    gameId,
    tHints: meta?.tHints,
    // `textLogo: true` opts out of icon art entirely so the shell renders its neon
    // text wordmark (and the filmstrip a monogram) - used for games whose only art
    // is a backdrop, not a clean cut-out logo.
    logo: meta?.textLogo === true ? '' : await resolveLogo({ slug, appImagePath, siblingLogo, logoUrl, gameUrl }),
    hero,
    accent: meta?.accent,
    // Download-only games stay in the carousel (greyed + ribboned) but can't be
    // launched in the kiosk; downloadUrl is the QR target (falls back to url).
    downloadOnly: meta?.downloadOnly === true ? true : undefined,
    downloadUrl: typeof meta?.downloadUrl === 'string' ? meta.downloadUrl : undefined,
    operatorOnly: meta?.operatorOnly === true ? true : undefined,
    sounds: { music: (await exists(join(dir, 'music.ogg'))) ? join(dir, 'music.ogg') : undefined,
              voice: (await exists(join(dir, 'voice.ogg'))) ? join(dir, 'voice.ogg') : undefined },
    controls: meta?.controls ?? undefined,
    manifestVersion: Number.isSafeInteger(manifestVersion) && manifestVersion > 0 ? manifestVersion : undefined,
    developer: typeof meta?.developer === 'string' ? meta.developer.trim() || undefined : undefined,
    // Author-declared Lightning address - the post-game zap ask tips the game's
    // developer directly, falling back to the booth's own donation address.
    tips: typeof meta?.tips === 'string' && meta.tips.trim().length >= 6 ? meta.tips.trim() : undefined,
    description: typeof meta?.description === 'string' ? meta.description.trim() || undefined : undefined,
    genres: stringArray(meta?.genres),
    inputModes: inputModes(meta?.inputModes),
    controller: controllerContract(meta?.controller, meta, launch.kind),
    controlHints: stringArray(meta?.controlHints),
    sessionMinutes: Number.isSafeInteger(sessionMinutes) && sessionMinutes > 0 && sessionMinutes <= 1440 ? sessionMinutes : undefined,
    players: playerRange(meta?.players),
    network: networkMode(meta?.network, launch.kind),
    conferenceFallback: meta?.conferenceFallback === true ? true : undefined,
    ageRating: typeof meta?.ageRating === 'string' ? meta.ageRating.trim() || undefined : undefined,
    capabilities: capabilities(meta?.capabilities),
    rewardRules: rewardRules(meta?.rewardRules),
    allowedOrigins: normaliseOrigins(meta?.allowedOrigins),
    available,
    availabilityReason,
    order: typeof meta?.order === 'number' ? meta.order : 999,
    scoreAuthorities: Array.isArray(meta?.scoreAuthorities) ? meta.scoreAuthorities.filter((key: unknown): key is string => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key)).slice(0, 8) : undefined,
    scoreKind: typeof meta?.scoreKind === 'number' ? meta.scoreKind : undefined,
    scoreField: typeof meta?.scoreField === 'string' ? meta.scoreField : undefined,
    scoreDir: meta?.scoreDir === 'asc' || meta?.scoreDir === 'desc' ? meta.scoreDir : undefined,
  }
}
