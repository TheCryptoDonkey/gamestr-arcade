import {mountPhoneController,menuPhoneSpec,gamePhoneSpec} from '../../shared/ui/phone-controller'
import {DEFAULT_CONTROLLER_RELAY} from '../../shared/controller-relay'
import {applyPhoneGamepad} from '../../shared/phone-input'
import {isControllerSpec} from '@forgesworn/joystick-protocol'
/**
 * gamestr-arcade - renderer entry point.
 *
 * Boots the hero carousel and wires keyboard + gamepad input to it.
 *
 * Data source:
 *   - Electron: real games via `window.arcade.listGames()` (IPC → folder scan).
 *   - Plain browser (Vite preview, no `window.arcade`): a mock list, so the
 *     carousel can be screenshotted at 1920×1080 during design work. The guard
 *     ensures the mock is never reached - nor even imported - on the Electron path.
 */

import './styles/carousel.css'
import '../../shared/ui/player-pairing.css'
import './styles/leaderboard.css'
import './styles/attract.css'
import './styles/crt.css'
import './styles/relay-panel.css'
import './styles/games-panel.css'
import './styles/download-panel.css'
import './styles/ready-panel.css'
import './styles/launch-overlay.css'
import './styles/donation-panel.css'
import { Carousel } from './ui/carousel'
import { InputController, isEditableTarget } from './ui/input'
import { formatScore, mountLeaderboard } from './ui/leaderboard-panel'
import { readCachedBoard } from './leaderboard/cache'
import { boardFor } from './leaderboard/gamestr-reduce'
import { shortenNpub } from './leaderboard/profiles'
import { RelayPanel } from './ui/relay-panel'
import { GamesPanel } from './ui/games-panel'
import { DownloadPanel } from './ui/download-panel'
import { ReadyPanel } from './ui/ready-panel'
import { restoreCarouselFocus } from './ui/return-focus'
import { LaunchOverlay } from './ui/launch-overlay'
import { DonationPanel } from './ui/donation-panel'
import { RelayStore } from './leaderboard/relay-store'
import { hottestTonight, recordSession } from './session-stats'
import { ArcadeAudio } from './ui/audio'
import { AttractMode } from './ui/attract'
import { CrtOverlay } from './ui/crt'
import { takesPhonePipe, type ArcadeConfig, type Game } from '../../shared/types'

const inElectron = typeof window.arcade !== 'undefined'
const launcherPhoneSpec = inElectron
  ? { ...menuPhoneSpec, slots: { ...menuPhoneSpec.slots, X: { label: 'Install games' } } }
  : menuPhoneSpec
let controllerRelay = DEFAULT_CONTROLLER_RELAY
const phone = mountPhoneController(snapshot=> {applyPhoneGamepad(snapshot);if(typeof window.arcade !== 'undefined')window.arcade.phoneInput(snapshot)},()=>controllerRelay,
  // Left on the pairing button, focus would make Enter press that button instead of choosing a game.
  ()=>document.getElementById('app')?.focus())
phone.setSpec(launcherPhoneSpec)
if (inElectron) window.arcade.onPhoneProfile(spec => { phone.setSpec(isControllerSpec(spec) ? spec : launcherPhoneSpec) })

if (inElectron) {
  const playerButton = document.createElement('button'); playerButton.type = 'button'; playerButton.className = 'arcade-player-open'; playerButton.textContent = 'Player · guest (Y / P)'
  document.body.append(playerButton)
  let connected = false, pairing: { update(state: import('../../shared/conference-player').PlayerState): void; close(): void } | undefined
  window.arcade.onPlayerState(state => {
    connected = state.status === 'connected'
    playerButton.textContent = connected ? 'Finish / Next player' : state.status === 'unavailable' ? 'Reconnect player · or play as guest' : 'Player · guest (Y / P)'
    playerButton.title = state.message ?? (state.pubkey ? `Player ${state.pubkey.slice(0, 12)}…` : 'Connect My Signet or Cambium, or play as guest')
    if (!connected && state.status !== 'pairing' && state.status !== 'confirm') phone.disconnect()
    pairing?.update(state)
  })
  playerButton.onclick = async () => {
    playerButton.disabled = true
    window.dispatchEvent(new CustomEvent('gamestr:player-pairing', { detail: true }))
    try {
      if (connected) { phone.disconnect(); await window.arcade.endPlayerSession() }
      const [{ showPlayerPairing }, { default: editions }] = await Promise.all([import('../../shared/ui/player-pairing'), import('../../../web.editions.json')])
      const modal = showPlayerPairing({ start: () => window.arcade.startPlayerPairing(), confirm: () => window.arcade.confirmPlayerPairing(), end: () => { void window.arcade.endPlayerSession() } }, editions.gamestr.defaultOrigin)
      pairing = modal
      await modal.result
    } finally { pairing = undefined; playerButton.disabled = false; window.dispatchEvent(new CustomEvent('gamestr:player-pairing', { detail: false })) }
  }
}

async function loadGames(): Promise<Game[]> {
  if (inElectron) return window.arcade.listGames()
  // Browser preview: prefer the dev server's real-games bridge (vite.preview.config.ts
  // serves /__games from the actual folder scan) so the preview reflects the real
  // cabinet. Falls back to MOCK_GAMES when the bridge isn't present (plain `vite`).
  try {
    const res = await fetch('/__games')
    if (res.ok) {
      const real = (await res.json()) as Game[]
      if (Array.isArray(real) && real.length) return real
    }
  } catch {
    /* no bridge → design-preview mock */
  }
  // Dynamically imported so the mock is tree-shaken out of the Electron bundle.
  const { MOCK_GAMES } = await import('./mock-games')
  return MOCK_GAMES
}

async function loadConfig(): Promise<ArcadeConfig> {
  if (inElectron) return window.arcade.getConfig()
  const { MOCK_CONFIG } = await import('./mock-config')
  return MOCK_CONFIG
}

function showMessage(host: HTMLElement, text: string): void {
  host.classList.add('arcade')
  host.innerHTML = `<div class="boot-message">${text}</div>`
}

async function boot(): Promise<void> {
  const host = document.getElementById('app')
  if (!host) return
  const appHost = host

  showMessage(host, 'GAMESTR ARCADE<span class="boot-dim">booting…</span>')

  let games: Game[]
  let config: ArcadeConfig
  try {
    ;[games, config] = await Promise.all([loadGames(), loadConfig()])
  } catch (err) {
    showMessage(host, `Failed to load games<span class="boot-dim">${String(err)}</span>`)
    return
  }

  if (games.length === 0) {
    showMessage(host, 'NO GAMES FOUND<span class="boot-dim">drop a game into the games folder</span>')
    return
  }

  document.title = config.theme.title
  controllerRelay = config.controllerRelay ?? DEFAULT_CONTROLLER_RELAY
  const carousel = new Carousel(games, host, 0, {
    title: config.theme.title,
    wordmark: config.theme.wordmark,
    accent: config.theme.accent,
  })

  // Decorate the carousel with gamestr's live editorial flags (TRENDING / NEW).
  // Async + non-blocking: the cabinet shows instantly, badges pop in once the
  // catalogue (cached in the main process) resolves. Matched by slug.
  if (inElectron) {
    void window.arcade
      .gamestrCatalogue()
      .then(res => {
        const flags = new Map(res.entries.map(e => [e.slug, e]))
        let changed = false
        for (const g of games) {
          const c = flags.get(g.id) ?? flags.get(g.gameId)
          if (!c) continue
          g.trending = c.trending
          g.newRelease = c.newRelease
          g.featured = c.featured
          changed = true
        }
        if (changed) carousel.refocus()
      })
      .catch(() => {
        /* offline / no catalogue → no badges, no harm */
      })
  }

  // ── Wow-layer: audio, leaderboard, attract, CRT ────────────────────────────
  // In kiosk mode autoplay is permitted (see main), so SFX start un-muted; in a
  // browser preview they stay silent until the first gesture resumes the ctx.
  const audio = new ArcadeAudio({ muted: false })

  // Live record celebration: a new all-time #1 witnessed on the relay feed
  // becomes a moment the whole room sees (and hears, outside silent attract).
  function celebrateRecord(entry: import('../../shared/types').LeaderboardEntry, gameId: string): void {
    const recordGame = games.find(g => g.gameId === gameId)
    const label = (entry.name ?? shortenNpub(entry.pubkey)).toUpperCase()
    const existing = appHost.querySelector<HTMLElement>('.record-toast')
    if (existing) existing.remove()
    const el = document.createElement('div')
    el.className = 'record-toast'
    el.setAttribute('role', 'status')
    el.innerHTML = `<span class="record-star">★</span> NEW RECORD - <b></b> TAKES #1${recordGame ? ' ON ' + '<i></i>' : ''} · <span class="record-score"></span>`
    ;(el.querySelector('b') as HTMLElement).textContent = label
    if (recordGame) (el.querySelector('i') as HTMLElement).textContent = recordGame.name.toUpperCase()
    ;(el.querySelector('.record-score') as HTMLElement).textContent = formatScore(entry.score)
    appHost.appendChild(el)
    window.setTimeout(() => el.remove(), 7000)
    if (!attract.isActive) audio.playChime()
  }

  // Leaderboard board on the right (null when provider is 'none').
  const { show: showBoard, panel: lbPanel } = mountLeaderboard(host, config, inElectron, {
    onNewTopScore: (entry, gameId) => celebrateRecord(entry, gameId),
  })

  // CRT overlay mounted at the carousel's `.crt-anchor`, gated by config.
  const crtAnchor = host.querySelector<HTMLElement>('.crt-anchor') ?? host
  const crt = new CrtOverlay(crtAnchor, { enabled: config.theme.crt })

  // Per-game scoring (kind 5555 Other Stuff games carry their own score field +
  // direction; most games omit these and use the kind-30762 default).
  const scoringOf = (game: Game) =>
    game.scoreKind || game.scoreField || game.scoreDir || game.scoreAuthorities?.length
      ? { kind: game.scoreKind, field: game.scoreField, dir: game.scoreDir, authorityPubkeys: game.scoreAuthorities }
      : undefined

  // HOT TONIGHT: flag this cabinet's most-played game of the recent window and
  // repaint the showcase whenever the holder changes (also seeded at boot so
  // the badge survives an evening's restarts).
  function applyHotBadge(): void {
    const hot = hottestTonight()
    let changed = false
    for (const g of games) {
      const flag = hot !== null && g.gameId === hot.gameId ? true : undefined
      if (g.hotTonight !== flag) {
        g.hotTonight = flag
        changed = true
      }
    }
    if (changed) carousel.refocus()
  }
  applyHotBadge()

  // Feed the attract reel's top-scores strip from the cached all-time board -
  // no extra relay traffic, and cache freshness is maintained by the live panel.
  function attractScoresFor(game: Game): void {
    const raw = readCachedBoard(game.gameId)
    const dir = scoringOf(game)?.dir ?? 'desc'
    const top = boardFor(raw, 'all', 3, Math.floor(Date.now() / 1000), dir)
    attract.setScores(
      top.map(e => ({ label: e.name ?? shortenNpub(e.pubkey), score: formatScore(e.score) })),
    )
  }

  // Attract mode (idle demo reel). Overlays the cabinet under the CRT.
  const attract = new AttractMode(crtAnchor, {
    timeoutMs: config.attractTimeoutMs,
    carousel,
    onEnter: () => attractScoresFor(carousel.current()),
  })
  attract.start()

  // Drive the board + SFX off carousel selection. Stay silent while attract is
  // auto-advancing so idle demo mode makes no sound at all.
  carousel.onChange(game => {
    showBoard(game.gameId, scoringOf(game))
    if (attract.isActive) attractScoresFor(game)
    else audio.playMove()
  })
  // Seed the board with the initial selection (onChange only fires on movement).
  showBoard(carousel.current().gameId, scoringOf(carousel.current()))

  // Relay admin overlay: press 'r' to open/close.
  const relayConfig = config.leaderboard.provider === 'gamestr' ? config.leaderboard.relays : []
  const relayStore = new RelayStore(relayConfig)
  const relayPanel = new RelayPanel(host, relayStore, {
    onRelaysChanged: (enabledUrls) => {
      lbPanel?.setRelays(enabledUrls)
      // Re-seed the current game so scores reload on the new relay set.
      const currentGame = carousel.current()
      showBoard(currentGame.gameId)
    },
    onClose: () => {
      audio.playBack()
      attract.start()
    },
  })

  // Games Settings opens with G or controller X and lists games the kiosk
  // is missing (catalogue from the gamestr bundle, liveness from the score feed)
  // and adds them with one tap. Only meaningful under Electron (needs the IPC
  // bridge); harmless to construct in the browser preview.
  let installedGames = games
  const gamesPanel = new GamesPanel(host, {
    enableLocalGames: inElectron,
    getInstalledIds: () => installedGames.map(g => g.id),
    relays: () => relayStore.getEnabled(),
    onAdded: fresh => {
      installedGames = fresh
      // A freshly-added game needs to enter the carousel. The robust kiosk path
      // (matching the F5 admin rescan) is to refresh the shell; the operator is
      // already in the service menu, so a brief reload is acceptable.
      showMessage(host, 'GAME ADDED<span class="boot-dim">refreshing cabinet…</span>')
      window.setTimeout(() => window.location.reload(), 700)
    },
    onClose: () => {
      audio.playBack()
      attract.start()
    },
  })

  if (inElectron) {
    const gamesButton = document.createElement('button')
    gamesButton.type = 'button'
    gamesButton.className = 'arcade-games-open'
    gamesButton.textContent = 'Install games (G / Ⓧ)'
    gamesButton.addEventListener('click', toggleGamesSettings)
    host.append(gamesButton)
  }

  // Download-only games can't run in the kiosk - pressing play opens this panel
  // with a QR of the game's download URL so a visitor can grab it on their phone.
  const downloadPanel = new DownloadPanel(host, {
    onClose: () => {
      audio.playBack()
      attract.start()
    },
  })
  const closeDownloadPanel = (): void => {
    if (!downloadPanel.isOpen) return
    downloadPanel.close()
  }

  // ── Toast for launch errors ──────────────────────────────────────────────────
  function showErrorToast(msg: string): void {
    const existing = appHost.querySelector<HTMLElement>('.launch-error-toast')
    if (existing) existing.remove()
    const el = document.createElement('div')
    el.className = 'launch-error-toast'
    el.setAttribute('role', 'alert')
    el.textContent = msg
    appHost.appendChild(el)
    window.setTimeout(() => el.remove(), 5000)
  }

  // ── Launch / back ────────────────────────────────────────────────────────────
  // `inWebGame` tracks whether a web game is currently running so that the
  // input controller routes Back/Escape to the exit path while in-game.
  let inWebGame = false

  // Interstitial shown while a web game loads detached in the main process;
  // dismissed by game:web-ready / game:returned / game:error below.
  const launchOverlay = new LaunchOverlay(host)

  // Post-game donation ask: raised on return from a real session (gated below
  // on minSessionSeconds), dismissed by any control press or its own timer.
  const donationPanel = new DonationPanel(host, { onClose: () => attract.start() })
  let sessionStartedAt = 0
  let sessionGame: Game | null = null
  let launchPending = false

  const resetLaunch = (): void => {
    inWebGame = false
    phone.setSpec(launcherPhoneSpec)
    sessionStartedAt = 0
    sessionGame = null
    launchOverlay.hide()
    attract.start()
  }

  const startGame = (game: Game, join = false): void => {
    if (launchPending || sessionGame || downloadPanel.isOpen) return
    audio.playSelect()
    attract.stop()
    if (inElectron) {
      launchPending = true
      sessionGame = game
      if (game.kind === 'web') {
        inWebGame = true
        launchOverlay.show(game)
      }
      if (game.kind === 'web' || takesPhonePipe(game)) phone.setSpec(game.controller?.profile ?? gamePhoneSpec)
      void window.arcade.launch(game.id, join).then(started => {
        if (!sessionGame) return
        if (started) {
          sessionStartedAt = Date.now()
        } else {
          resetLaunch()
          carousel.refocus()
        }
      }).catch(error => {
        resetLaunch()
        carousel.refocus()
        showErrorToast(error instanceof Error ? error.message : String(error))
      }).finally(() => { launchPending = false })
    } else {
      // No-op in the browser preview; pulse the CTA so the press is visible.
      host.classList.add('cta-fired')
      window.setTimeout(() => {
        host.classList.remove('cta-fired')
        attract.start()
      }, 320)
    }
  }

  const readyPanel = new ReadyPanel(host, {
    onConfirm: game => startGame(game),
    onJoin: game => startGame(game, true),
    onInstall: async game => {
      Object.assign(game, await window.arcade.install(game.id))
      carousel.refocus()
    },
    onCancel: () => {
      audio.playBack()
      attract.start()
    },
  })

  const requestLaunch = (game = carousel.current()): void => {
    if (donationPanel.isOpen) { donationPanel.close(); return }
    if (inWebGame || downloadPanel.isOpen || gamesPanel.isOpen || relayPanel.isOpen) return
    // Download-only titles keep their direct take-home QR path.
    if (game.downloadOnly) {
      audio.playSelect()
      attract.stop()
      downloadPanel.open(game)
      return
    }
    if (inElectron && game.playOnActivate && game.available !== false) {
      startGame(game)
      return
    }
    attract.stop()
    readyPanel.open(game)
  }
  carousel.onActivate(requestLaunch)

  const backFromGame = (): void => {
    if (!inElectron || !inWebGame) {
      audio.playBack()
      return
    }
    audio.playBack()
    void window.arcade.back()
  }

  function toggleGamesSettings(): void {
    if (sessionGame || document.querySelector('dialog[open]')) return
    if (gamesPanel.isOpen) {
      gamesPanel.close()
      return
    }
    readyPanel.close(false)
    if (readyPanel.isOpen) return // An install is still running.
    donationPanel.close()
    relayPanel.close()
    closeDownloadPanel()
    gamesPanel.open()
    attract.stop()
  }

  // When the add-games panel is open it captures navigation so the operator can
  // pick + add a game with the gamepad (or keyboard) - a kiosk has no usable mouse
  // cursor. up/left → previous row, down/right → next, Ⓐ/Enter → ADD, Ⓑ/Start/Esc → close.
  const input = new InputController({
    onGamesSettings: inElectron ? toggleGamesSettings : undefined,
    onPairPlayer: () => { if (!inWebGame) document.querySelector<HTMLButtonElement>('.arcade-player-open:not(:disabled)')?.click() },
    onPrev: () => {
      if (inWebGame) return
      if (donationPanel.isOpen) { donationPanel.close(); return }
      if (gamesPanel.isOpen) gamesPanel.moveSelection(-1)
      else if (readyPanel.move(-1)) audio.playMove()
      else if (!readyPanel.isOpen && !downloadPanel.isOpen && !relayPanel.isOpen) carousel.prev()
    },
    onNext: () => {
      if (inWebGame) return
      if (donationPanel.isOpen) { donationPanel.close(); return }
      if (gamesPanel.isOpen) gamesPanel.moveSelection(1)
      else if (readyPanel.move(1)) audio.playMove()
      else if (!readyPanel.isOpen && !downloadPanel.isOpen && !relayPanel.isOpen) carousel.next()
    },
    onLaunch: () => {
      if (donationPanel.isOpen) { donationPanel.close(); return }
      if (gamesPanel.isOpen) { gamesPanel.activateSelected(); return }
      if (readyPanel.isOpen) { readyPanel.confirm(); return }
      if (downloadPanel.isOpen || relayPanel.isOpen) return
      requestLaunch()
    },
    onBack: () => {
      if (donationPanel.isOpen) { donationPanel.close(); return }
      if (readyPanel.isOpen) { readyPanel.close(); return }
      if (relayPanel.isOpen) { relayPanel.close(); return }
      if (gamesPanel.isOpen) { gamesPanel.close(); return }
      if (downloadPanel.isOpen) { closeDownloadPanel(); return }
      backFromGame()
    },
    onActivity: () => {
      // First real input resumes the audio context (browser autoplay gate).
      audio.resume()
      attract.onActivity()
    },
  }, { diagnostics: inElectron && window.arcade.gamepadDiagnostics, desktopPhonePairing: inElectron })
  input.start()
  window.addEventListener('gamestr:player-pairing', event => { if ((event as CustomEvent<boolean>).detail) attract.stop(); else attract.start() })

  // Grab keyboard focus so ← → / Enter work the moment the cabinet loads. In a
  // plain browser a freshly-opened tab leaves focus on the address bar, so the
  // window-level key handling sees nothing until the page is clicked - make the
  // shell focusable, focus it now, and re-grab on any click. Harmless under
  // Electron (the kiosk already owns focus; this just makes host.focus() effective).
  host.tabIndex = -1
  host.focus()
  host.addEventListener('pointerdown', () => host.focus())

  // Admin / demo keys. Intentionally outside InputController (not game-navigation intents).
  window.addEventListener('keydown', e => {
    // Ignore single-key shortcuts while typing in a field (e.g. the relay panel's
    // URL input - "wss://main.relay.gamestr.io" contains 'g', 'c', 'm', 'r'). Escape is
    // handled by the focused input's own handler.
    if (e.defaultPrevented || isEditableTarget(e.target) || document.querySelector('dialog[open]')) return
    if (e.key === 'c' || e.key === 'C') crt.toggle()
    else if (e.key === 'm' || e.key === 'M') audio.toggleMute()
    else if (e.key === 'r' || e.key === 'R') {
      readyPanel.close(false)
      gamesPanel.close()
      closeDownloadPanel()
      relayPanel.toggle()
      if (relayPanel.isOpen) attract.stop(); else attract.start()
    }
    else if (e.key === 'Escape') {
      donationPanel.close()
      readyPanel.close()
      relayPanel.close()
      gamesPanel.close()
      closeDownloadPanel()
    }
  })

  // Returning from a launched game re-focuses the carousel and resumes attract.
  if (inElectron) {
    window.arcade.onReturn(() => {
      inWebGame = false
      phone.setSpec(launcherPhoneSpec)
      launchOverlay.hide()
      // Resume attract watching - the timeout restarts from now so the player
      // gets the full idle period before demo mode kicks in again.
      attract.start()
      carousel.refocus()
      restoreCarouselFocus(host, () => !inWebGame && !readyPanel.isOpen &&
        !donationPanel.isOpen && !relayPanel.isOpen && !gamesPanel.isOpen && !downloadPanel.isOpen)
      // Session stats: real sessions feed the HOT TONIGHT badge (bounces are
      // filtered inside recordSession).
      if (sessionGame && sessionStartedAt) {
        recordSession(sessionGame.gameId, Date.now() - sessionStartedAt)
        applyHotBadge()
      }
      // The donation ask: only after a real session, never after a bounce.
      // A game author's manifest `tips` address wins (zap the developer);
      // the booth's own donation config is the fallback (zap the arcade).
      const donation = config.donation
      const playedMs = sessionStartedAt ? Date.now() - sessionStartedAt : 0
      const playedGame = sessionGame
      sessionStartedAt = 0
      sessionGame = null
      const tipAddress = playedGame?.tips
      if (playedGame && (tipAddress || donation) && playedMs >= (donation?.minSessionSeconds ?? 45) * 1000) {
        attract.stop()
        donationPanel.show(playedGame, {
          address: tipAddress ?? donation!.address,
          message: tipAddress
            ? `ZAP ${(playedGame.developer ?? 'THE DEVELOPER').toUpperCase()} - VALUE FOR VALUE`
            : donation!.message,
          showSeconds: donation?.showSeconds,
        })
        audio.playChime()
      }
    })
    window.arcade.onWebReady(() => {
      launchOverlay.hide()
    })
    window.arcade.onError(msg => {
      resetLaunch()
      showErrorToast(msg)
    })
  }

  // Expose tiny hooks so design-verification scripts can drive the cabinet
  // deterministically without synthesising key events. Browser-only.
  if (!inElectron) {
    Object.assign(window as unknown as Record<string, unknown>, {
      __carousel: carousel,
      __crt: crt,
      __attract: attract,
      __audio: audio,
      __relayPanel: relayPanel,
      __relayStore: relayStore,
      __downloadPanel: downloadPanel,
      __readyPanel: readyPanel,
    })
    // Deterministic visual-QA route used by screenshots and accessibility checks.
    // It exists only in the browser preview; production Electron never reads it.
    if (new URLSearchParams(window.location.search).get('panel') === 'ready') {
      window.setTimeout(() => requestLaunch(), 0)
    }
  }

  if (inElectron) {
    void window.arcade.markReady().catch(err => {
      console.error(`[arcade] failed to publish renderer readiness: ${String(err)}`)
    })
  }
}

void boot()
