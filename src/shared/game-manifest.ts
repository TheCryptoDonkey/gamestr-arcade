import { controllerProfileFromGameDefinition, isControllerSpec } from '@forgesworn/joystick-protocol'
import type {
  Game,
  GameCapabilities,
  GameControllerContract,
  GameInputMode,
  GameInputAdapter,
  GameNetworkMode,
  GameRewardRules,
  GameRooms,
} from './types'

/**
 * Environment names a manifest may ask the cabinet to fill in. The manifest
 * picks the name and the cabinet picks the value, so the pattern keeps loader,
 * PATH and HOME variables out of reach.
 */
export const SESSION_DATA_ENV = /^[A-Z][A-Z0-9_]{0,55}_DATA_DIR$/

function prettify(slug: string): string {
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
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

export function validWebUrl(value: string): boolean {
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

/** The data folder variable a native game asks for. `null` when the setting is unusable. */
export function sessionDataEnv(meta: Record<string, any> | null, kind: Game['kind']): string | null | undefined {
  const env = kind === 'appimage' ? meta?.sessionDataEnv : undefined
  if (env === undefined) return undefined
  return typeof env === 'string' && SESSION_DATA_ENV.test(env) ? env : null
}

type FolderFields = 'id' | 'kind' | 'exec' | 'url' | 'logo' | 'hero' | 'sounds' | 'sessionData' | 'available' | 'availabilityReason'

/** What a `game.json` says about a game. The caller adds its files and whether it can run. */
export function manifestFields(slug: string, meta: Record<string, any> | null, kind: Game['kind']): Omit<Game, FolderFields> {
  const sessionMinutes = Number(meta?.sessionMinutes)
  const manifestVersion = Number(meta?.manifestVersion)

  return {
    name: meta?.name ?? prettify(slug),
    tagline: meta?.tagline,
    args: Array.isArray(meta?.args) ? (meta.args as unknown[]).map(String) : undefined,
    publicRooms: kind === 'appimage' ? publicRooms(meta?.publicRooms) : undefined,
    gameId: meta?.gameId ?? slug,
    tHints: meta?.tHints,
    accent: meta?.accent,
    // Download-only games stay in the carousel (greyed + ribboned) but can't be
    // launched in the kiosk; downloadUrl is the QR target (falls back to url).
    downloadOnly: meta?.downloadOnly === true ? true : undefined,
    downloadUrl: typeof meta?.downloadUrl === 'string' ? meta.downloadUrl : undefined,
    operatorOnly: meta?.operatorOnly === true ? true : undefined,
    controls: meta?.controls ?? undefined,
    manifestVersion: Number.isSafeInteger(manifestVersion) && manifestVersion > 0 ? manifestVersion : undefined,
    developer: typeof meta?.developer === 'string' ? meta.developer.trim() || undefined : undefined,
    // Author-declared Lightning address - the post-game zap ask tips the game's
    // developer directly, falling back to the booth's own donation address.
    tips: typeof meta?.tips === 'string' && meta.tips.trim().length >= 6 ? meta.tips.trim() : undefined,
    description: typeof meta?.description === 'string' ? meta.description.trim() || undefined : undefined,
    genres: stringArray(meta?.genres),
    inputModes: inputModes(meta?.inputModes),
    controller: controllerContract(meta?.controller, meta, kind),
    controlHints: stringArray(meta?.controlHints),
    sessionMinutes: Number.isSafeInteger(sessionMinutes) && sessionMinutes > 0 && sessionMinutes <= 1440 ? sessionMinutes : undefined,
    players: playerRange(meta?.players),
    network: networkMode(meta?.network, kind),
    conferenceFallback: meta?.conferenceFallback === true ? true : undefined,
    ageRating: typeof meta?.ageRating === 'string' ? meta.ageRating.trim() || undefined : undefined,
    capabilities: capabilities(meta?.capabilities),
    rewardRules: rewardRules(meta?.rewardRules),
    allowedOrigins: normaliseOrigins(meta?.allowedOrigins),
    order: typeof meta?.order === 'number' ? meta.order : 999,
    scoreAuthorities: Array.isArray(meta?.scoreAuthorities) ? meta.scoreAuthorities.filter((key: unknown): key is string => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key)).slice(0, 8) : undefined,
    scoreKind: typeof meta?.scoreKind === 'number' ? meta.scoreKind : undefined,
    scoreField: typeof meta?.scoreField === 'string' ? meta.scoreField : undefined,
    scoreDir: meta?.scoreDir === 'asc' || meta?.scoreDir === 'desc' ? meta.scoreDir : undefined,
  }
}
