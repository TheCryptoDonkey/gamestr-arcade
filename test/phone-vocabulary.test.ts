import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicaliseSpec, type ControllerSpec } from '@forgesworn/joystick-protocol'
import { encodePairingUrl } from '@forgesworn/joystick-host'
import { DEFAULT_CONTROLLER_RELAY } from '../src/shared/controller-relay'
import { cabinetPhoneSpec, gamePhoneSpec, menuPhoneSpec } from '../src/shared/phone-specs'

/** Phone layouts from every game.json in a folder of tiles. */
function shippedProfiles(folder: string): [string, ControllerSpec][] {
  return readdirSync(folder).flatMap(game => {
    const file = join(folder, game, 'game.json')
    const profile = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).controller?.profile : undefined
    return profile ? [[file, profile] as [string, ControllerSpec]] : []
  })
}

describe('phone layouts and the relay word list', () => {
  const profiles = ['games', 'src/web/cabinet/games', 'examples/game-definitions/600'].flatMap(shippedProfiles)

  it('finds the shipped layouts', () => {
    expect(profiles.length).toBeGreaterThanOrEqual(8)
  })
  it.each([['menu', menuPhoneSpec], ['cabinet menu', cabinetPhoneSpec], ['general game', gamePhoneSpec], ...profiles] as [string, ControllerSpec][])('%s reaches the phone unchanged', (_, spec) => {
    const canonical = canonicaliseSpec(spec)
    expect(canonical?.stripped).toEqual([])
    expect(canonical?.spec).toEqual(spec)
  })
  it('names the default relay in every pairing link', () => {
    const link = new URL(encodePairingUrl({ sessionId: 'ABCDEF', ws: DEFAULT_CONTROLLER_RELAY, version: 2 }, 'https://pad.forgesworn.dev/'))
    expect(link.searchParams.get('w')).toBe(DEFAULT_CONTROLLER_RELAY)
  })
})
