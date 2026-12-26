import { cabinetExitPressedFromPads } from '../../shared/gamepad'
import { phoneAsGamepad, type PhoneSnapshot } from '../../shared/phone-input'
import type { Game } from '../../shared/types'
import { el } from './dom'
import { createTestGame } from './test-game'

/**
 * Sites that let another page show them, checked on 26 December 2026. The rest
 * get a link: a page cannot tell that a frame was refused.
 */
const FRAMEABLE = new Set([
  'https://blockstr.io',
  'https://forgesworn.dev',
  'https://sats-man.com',
  'https://www.spacezappers.com',
  'https://ledger.playechoseven.com',
  'https://unicorn.dergigi.com',
  'https://otherstuff.ai',
])
/** The arcade shows a web game after this long even if it is still loading. */
const REVEAL_MS = 45_000
/** While a web game loads, any of these goes back: B, View, Menu, Guide. */
const BACK_BUTTONS = [1, 8, 9, 16]

// Taken before the phone SDK adds the phone to the controllers a page can see.
const physicalGamepads = navigator.getGamepads?.bind(navigator) ?? (() => [])

export interface GameScreen { close(): void }

export interface GameScreenHooks {
  phone(): PhoneSnapshot
  onReady(): void
  onExit(): void
}

/**
 * Runs a game over the arcade screen. The arcade screen's own input code stops
 * at an open `web-cabinet` dialog, as it does behind a running game on an arcade.
 */
export function openGame(game: Game, join: boolean, hooks: GameScreenHooks): GameScreen {
  const dialog = el('dialog', 'web-cabinet web-cabinet-game')
  dialog.setAttribute('aria-label', game.name)
  dialog.tabIndex = -1
  if (game.accent) dialog.style.setProperty('--accent', game.accent)

  const bar = el('header', 'wc-bar')
  const note = el('p', 'wc-note')
  const back = el('button', 'wc-button', 'Back to the arcade')
  back.type = 'button'
  back.onclick = () => dialog.close()
  bar.append(el('strong', 'wc-name', game.name), note, back)
  dialog.append(bar)

  let loading = false
  let timer: number | undefined
  let exitHeld = true
  let update = (_pads: Gamepad[], _phone: PhoneSnapshot): void => {}

  const link = (label: string): HTMLAnchorElement => {
    const anchor = el('a', 'wc-button', label)
    anchor.href = game.url!
    anchor.target = '_blank'
    anchor.rel = 'noopener noreferrer'
    return anchor
  }

  if (game.kind === 'appimage') {
    const test = createTestGame(game, join)
    note.textContent = 'Test screen in place of the real game'
    dialog.append(test.element)
    dialog.addEventListener('keydown', test.onKey)
    dialog.addEventListener('keyup', test.onKey)
    update = test.update
  } else if (FRAMEABLE.has(new URL(game.url!).origin)) {
    const frame = el('iframe', 'wc-frame')
    frame.title = game.name
    frame.allow = 'gamepad; autoplay; fullscreen'
    // A game may not steer this page. On an arcade it has a window of its own.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock allow-modals')
    frame.src = game.url!
    bar.insertBefore(link('Open in a new tab'), back)
    dialog.append(frame)
    dialog.classList.add('is-loading')
    loading = true
    const reveal = (): void => {
      if (!loading) return
      loading = false
      window.clearTimeout(timer)
      dialog.classList.remove('is-loading')
      frame.focus()
      hooks.onReady()
    }
    frame.onload = reveal
    timer = window.setTimeout(reveal, REVEAL_MS)
    update = (_pads, phone) => {
      note.textContent = phone.connected ? 'Your phone cannot control this game from a web page. On an arcade it can.' : ''
    }
  } else {
    const card = el('section', 'wc-card')
    card.append(
      el('h2', '', `${game.name} opens in its own tab`),
      el('p', '', 'This game’s site does not let other pages show it. On an arcade it opens full screen.'),
      link(`Open ${game.name}`),
    )
    dialog.append(card)
    hooks.onReady()
  }

  let frameId = 0
  const tick = (): void => {
    const pads = Array.from(physicalGamepads()).filter((pad): pad is Gamepad => pad !== null)
    const phone = hooks.phone()
    // As on an arcade, the phone can close a web game but not a native one.
    const phonePad = game.kind === 'web' ? phoneAsGamepad(phone) : null
    const closing = phonePad ? [...pads, phonePad] : pads
    const pressed = cabinetExitPressedFromPads(closing)
      || (loading || !dialog.querySelector('.wc-frame')) && game.kind === 'web'
        && closing.some(pad => BACK_BUTTONS.some(index => pad.buttons[index]?.pressed))
    if (pressed && !exitHeld) { dialog.close(); return }
    exitHeld = pressed
    update(pads, phone)
    frameId = requestAnimationFrame(tick)
  }

  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frameId)
    window.clearTimeout(timer)
    dialog.remove()
    hooks.onExit()
  }, { once: true })

  document.body.append(dialog)
  dialog.showModal()
  dialog.focus()
  frameId = requestAnimationFrame(tick)
  return { close: () => dialog.close() }
}
