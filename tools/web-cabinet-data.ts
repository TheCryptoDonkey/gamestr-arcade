import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { manifestFields, validWebUrl } from '../src/shared/game-manifest'
import type { ArcadeConfig, Game } from '../src/shared/types'

/**
 * Everything the web cabinet page loads: the public tiles, read as an arcade
 * reads them, and the arcade settings a page may see. Only files in
 * the repository count, so a native build on this machine cannot get in.
 */
export async function webCabinetData(projectRoot: string): Promise<{ config: ArcadeConfig; games: Game[] }> {
  const readJson = async (path: string): Promise<Record<string, any>> => JSON.parse(await readFile(join(projectRoot, path), 'utf8'))
  const tracked = new Set(execFileSync('git', ['ls-files', 'games'], { cwd: projectRoot, encoding: 'utf8' }).split('\n'))
  const [settings, editorial] = await Promise.all([readJson('arcade.config.json'), readJson('web.editorial.json')])

  const games: Game[] = []
  for (const path of tracked) {
    const slug = /^games\/([a-z0-9-]+)\/game\.json$/.exec(path)?.[1]
    if (!slug) continue
    const meta = await readJson(path)
    if (meta.operatorOnly === true || typeof meta.url !== 'string' || !validWebUrl(meta.url)) continue
    const art = (names: string[]): string | undefined => {
      const name = names.find(each => tracked.has(`games/${slug}/${each}`))
      return name && `/game-art/${slug}/${name}`
    }
    games.push({
      id: slug,
      kind: 'web',
      url: meta.url,
      ...manifestFields(slug, meta, 'web'),
      logo: meta.textLogo === true ? '' : art(['logo.png', 'logo.webp', 'logo.svg']) ?? meta.logoUrl ?? '',
      hero: art(['hero.webp', 'hero.png', 'hero.jpg']) ?? meta.heroUrl,
      featured: editorial.featured.includes(slug),
      trending: editorial.trending.includes(slug),
      newRelease: editorial.new.includes(slug),
      available: true,
    })
  }
  games.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))

  // Named one by one: a booth's settings can hold a wallet connection.
  const config: ArcadeConfig = {
    gamesDir: 'games',
    kiosk: false,
    theme: settings.theme,
    attractTimeoutMs: settings.attractTimeoutMs,
    leaderboard: settings.leaderboard,
    controllerRelay: settings.controllerRelay,
  }
  return { config, games }
}
