import { cabinetExitPressedFromPads } from '../../shared/gamepad'
import type { PhoneSnapshot } from '../../shared/phone-input'
import type { Game } from '../../shared/types'
import { el } from './dom'
import { createTestGame } from './test-game'

// Taken before the phone SDK adds the phone to the controllers a page can see.
const physicalGamepads = navigator.getGamepads?.bind(navigator) ?? (() => [])

export interface GameScreen { close(): void }

export interface GameScreenHooks {
  phone(): PhoneSnapshot
  onExit(): void
}

/**
 * Opens the test screen for a game over the arcade screen. The arcade screen's own input code stops
 * at an open `web-cabinet` dialog, as it does behind a running game on an arcade.
 */
export function openGame(game: Game, join: boolean, hooks: GameScreenHooks): GameScreen {
  const dialog = el('dialog', 'web-cabinet web-cabinet-game')
  dialog.setAttribute('aria-label', game.name)
  dialog.tabIndex = -1
  if (game.accent) dialog.style.setProperty('--accent', game.accent)

  const bar = el('header', 'wc-bar')
  const back = el('button', 'wc-button', 'Back to the arcade')
  back.type = 'button'
  back.onclick = () => dialog.close()
  bar.append(el('strong', 'wc-name', game.name), el('p', 'wc-note', 'Controls test. The real game runs on an arcade cabinet, not in this page.'), back)
  const test = createTestGame(game, join)
  dialog.append(bar, test.element)
  dialog.addEventListener('keydown', test.onKey)
  dialog.addEventListener('keyup', test.onKey)

  let exitHeld = true
  let frameId = 0
  const tick = (): void => {
    const pads = Array.from(physicalGamepads()).filter((pad): pad is Gamepad => pad !== null)
    // As on an arcade, the phone cannot close a native game.
    const pressed = cabinetExitPressedFromPads(pads)
    if (pressed && !exitHeld) { dialog.close(); return }
    exitHeld = pressed
    test.update(pads, hooks.phone())
    frameId = requestAnimationFrame(tick)
  }

  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frameId)
    dialog.remove()
    hooks.onExit()
  }, { once: true })

  document.body.append(dialog)
  dialog.showModal()
  dialog.focus()
  frameId = requestAnimationFrame(tick)
  return { close: () => dialog.close() }
}
