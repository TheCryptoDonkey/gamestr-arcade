import editions from '../../../web.editions.json'
import { ConferencePlayer, type PlayerState } from '../../shared/conference-player'
import { neutralPhone } from '../../shared/phone-input'
import type { ArcadeConfig, Game } from '../../shared/types'
import { openGame, type GameScreen } from './game-screen'
import { CONTROLLER_TEST, testTiles } from './tiles'

/** Written by the build: the public tiles and the parts of the arcade settings a page may see. */
interface CabinetData { config: ArcadeConfig; games: Game[] }

const NEEDS_ARCADE = 'Adding games needs a real arcade. To try a tile here, choose Test cabinet.'

async function loadData(): Promise<CabinetData> {
  const response = await fetch('/cabinet/games.json')
  if (!response.ok) throw new Error(`The game list did not load (${response.status}).`)
  return response.json()
}

/**
 * Stands in for the desktop arcade behind its own screen, so that screen runs in a web page unchanged.
 * Menus, controllers, phone pairing, sign-in, scores and rooms are the real ones. Native games are not.
 */
export function createArcadeBridge(): Window['arcade'] {
  const data = loadData()
  let games: Game[] = []
  let screen: GameScreen | null = null
  let phone = neutralPhone()
  let returned = (): void => {}
  let ready = (): void => {}
  let failed = (_message: string): void => {}
  let playerChanged = (_state: PlayerState): void => {}
  const player = new ConferencePlayer({
    appName: 'Gamestr Arcade',
    origin: editions.gamestr.defaultOrigin,
    onChange: state => playerChanged(state),
  })
  window.addEventListener('pagehide', () => player.end())

  return {
    startPlayerPairing: () => player.start(),
    confirmPlayerPairing: async () => { player.confirm() },
    endPlayerSession: async () => player.end(),
    onPlayerState: cb => { playerChanged = cb },
    phoneInput: snapshot => { phone = snapshot },
    // The arcade uses this for a web game that sends its own phone layout. A framed game cannot.
    onPhoneProfile: () => {},
    gamepadDiagnostics: false,
    getConfig: async () => (await data).config,
    async listGames() {
      const own = [...testTiles(), CONTROLLER_TEST]
      const replaced = new Set(own.map(game => game.id))
      games = [...own, ...(await data).games.filter(game => !replaced.has(game.id))]
      return games
    },
    async launch(id, join = false) {
      if (screen) return false
      const game = games.find(each => each.id === id)
      if (!game) { failed(`Unknown game id: ${id}`); return false }
      screen = openGame(game, join, {
        phone: () => phone,
        onReady: () => ready(),
        onExit: () => { screen = null; returned() },
      })
      return true
    },
    back: async () => screen?.close(),
    markReady: async () => true,
    onReturn: cb => { returned = cb },
    onWebReady: cb => { ready = cb },
    onError: cb => { failed = cb },
    install: async () => { throw new Error(NEEDS_ARCADE) },
    localGames: async () => ({
      bundled: [],
      canDownloadPallasite: false,
      canLinkWindowsGames: false,
      pallasiteDesktopSelected: false,
      proofOfPlayLinked: false,
      proofOfPlayPack: undefined,
      unavailableReason: NEEDS_ARCADE,
    }),
    downloadPallasite: async () => { throw new Error(NEEDS_ARCADE) },
    linkWindowsGame: async () => { throw new Error(NEEDS_ARCADE) },
    gamestrCatalogue: async () => { throw new Error(NEEDS_ARCADE) },
    gamestrImport: async () => ({ ok: false, error: NEEDS_ARCADE }),
  }
}
