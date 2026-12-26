/**
 * Controller-first pre-launch contract.
 *
 * A remote or native game never replaces the cabinet without first telling the
 * player what it needs, how it is controlled, and whether it is actually ready.
 */

import type { Game, GameInputMode } from '../../../shared/types'
import { watchRooms, type RoomsState } from '../public-rooms'

/** Rooms listed on the panel. The game's own page shows the rest. */
const SHOWN_ROOMS = 3

export interface ReadyPanelOptions {
  onConfirm: (game: Game) => void
  /** Open the game on its join page. */
  onJoin?: (game: Game) => void
  onInstall?: (game: Game) => Promise<void>
  onCancel?: () => void
}

export interface ReadyStatus {
  label: string
  detail: string
  tone: 'ready' | 'online' | 'blocked'
}

const INPUT_LABELS: Record<GameInputMode, string> = {
  gamepad: 'GAMEPAD',
  keyboard: 'KEYBOARD',
  pointer: 'POINTER',
  touch: 'TOUCH',
}

export function readyStatusFor(game: Game): ReadyStatus {
  if (game.available === false) {
    return {
      label: 'NOT READY',
      detail: game.availabilityReason || 'This game is unavailable on the cabinet.',
      tone: 'blocked',
    }
  }
  if (game.cabinetInstall === 'available') {
    if (game.kind === 'appimage') {
      return { label: 'INSTALL AVAILABLE', detail: 'Download and install the game on this arcade.', tone: 'ready' }
    }
    return { label: 'INSTALL AVAILABLE', detail: 'Install the bundled game for offline play on this arcade.', tone: 'ready' }
  }
  if (game.cabinetInstall === 'installed' && game.kind === 'web') {
    return { label: 'INSTALLED', detail: 'Local practice play. Online scores and payments are unavailable in this edition.', tone: 'ready' }
  }
  if (game.localSite || game.network === 'offline') {
    return { label: 'OFFLINE READY', detail: 'Playable without conference Wi-Fi.', tone: 'ready' }
  }
  if (game.kind === 'appimage') {
    return {
      label: game.network === 'required' ? 'ONLINE GAME' : 'LOCAL BUILD',
      detail: game.network === 'required' ? 'Internet connection required.' : 'Runs as a native cabinet game.',
      tone: game.network === 'required' ? 'online' : 'ready',
    }
  }
  if (game.network === 'optional') {
    return { label: 'ONLINE + OFFLINE', detail: 'Some connected features may be unavailable offline.', tone: 'ready' }
  }
  return { label: 'ONLINE REQUIRED', detail: 'This web game needs a working connection.', tone: 'online' }
}

export function controlsFor(game: Game): string[] {
  const out: string[] = game.controlHints?.length ? [...game.controlHints] : []
  if (!out.length && game.inputModes?.length) {
    out.push(game.inputModes.map(mode => INPUT_LABELS[mode]).join(' + '))
  }
  if (!game.controlHints?.length && game.controls) {
    const move = [game.controls.left, game.controls.up, game.controls.down, game.controls.right]
      .filter((v): v is string => !!v)
    if (move.length) out.push(`MOVE ${Array.from(new Set(move)).join(' / ')}`)
    if (game.controls.fire) out.push(`ACTION ${game.controls.fire}`)
  }
  if (game.inputModes?.includes('gamepad') && !out.includes('VIEW + MENU = RETURN TO ARCADE')) {
    out.push('VIEW + MENU = RETURN TO ARCADE')
  }
  return out.length ? out : ['GAME CONTROLS SHOWN AFTER LAUNCH']
}

export function capabilitiesFor(game: Game): string[] {
  const c = game.capabilities
  if (!c) return ['NO EXTRA CABINET ACCESS DECLARED']
  const out: string[] = []
  if (c.nostrSign) out.push('GUEST NOSTR SIGNING')
  if (c.walletPay) out.push('LIGHTNING PAYMENTS')
  if (c.persistentStorage) out.push('SAVED LOCAL DATA')
  if (c.externalNavigation) out.push('EXTERNAL NAVIGATION')
  return out.length ? out : ['NO EXTRA CABINET ACCESS']
}

function playerLabel(game: Game): string | undefined {
  const p = game.players
  if (!p) return undefined
  return p.min === p.max ? `${p.min} PLAYER${p.min === 1 ? '' : 'S'}` : `${p.min}–${p.max} PLAYERS`
}

export class ReadyPanel {
  private readonly overlay: HTMLElement
  private readonly nameEl: HTMLElement
  private readonly manifestEl: HTMLElement
  private readonly bylineEl: HTMLElement
  private readonly statusEl: HTMLElement
  private readonly statusDetailEl: HTMLElement
  private readonly factsEl: HTMLElement
  private readonly controlsEl: HTMLElement
  private readonly capabilitiesEl: HTMLElement
  private readonly gridEl: HTMLElement
  private readonly roomsEl: HTMLElement
  private readonly roomListEl: HTMLElement
  private readonly roomCountEl: HTMLElement
  private readonly joinBtn: HTMLButtonElement
  private readonly startBtn: HTMLButtonElement
  private readonly cancelBtn: HTMLButtonElement
  private readonly opts: ReadyPanelOptions
  private game: Game | null = null
  private previousFocus: HTMLElement | null = null
  private inerted: HTMLElement[] = []
  private _open = false
  private installing = false
  private focusTimer: number | null = null
  /** The action the controller's A button takes. */
  private selected: HTMLButtonElement
  private stopRooms: (() => void) | null = null

  constructor(host: HTMLElement, opts: ReadyPanelOptions) {
    this.opts = opts
    this.overlay = document.createElement('div')
    this.overlay.className = 'ready-overlay'
    this.overlay.setAttribute('aria-hidden', 'true')
    this.overlay.inert = true
    this.overlay.innerHTML = `
      <section class="ready-panel" role="dialog" aria-modal="true" aria-labelledby="ready-title" aria-describedby="ready-status-detail">
        <header class="ready-head">
          <span class="ready-kicker">● CABINET CHECK</span>
          <span class="ready-manifest">MANIFEST V2</span>
        </header>
        <div class="ready-title-row">
          <div>
            <h2 id="ready-title" class="ready-name"></h2>
            <p class="ready-byline"></p>
          </div>
          <div class="ready-status" data-tone="ready">
            <span class="ready-status-dot"></span>
            <span class="ready-status-label"></span>
          </div>
        </div>
        <p id="ready-status-detail" class="ready-status-detail"></p>
        <div class="ready-facts"></div>
        <div class="ready-grid">
          <section class="ready-block">
            <h3>CONTROLS</h3>
            <ul class="ready-controls"></ul>
          </section>
          <section class="ready-block">
            <h3>REQUESTED ACCESS</h3>
            <ul class="ready-capabilities"></ul>
          </section>
          <section class="ready-block ready-rooms" hidden>
            <h3>PUBLIC ROOMS<span class="ready-room-count"></span></h3>
            <ul class="ready-room-list" aria-live="polite"></ul>
            <p class="ready-rooms-note">You may need to sign in or update.</p>
          </section>
        </div>
        <footer class="ready-actions">
          <button class="ready-cancel" type="button">Ⓑ / ESC&nbsp;&nbsp;BACK</button>
          <button class="ready-join" type="button" hidden><span class="ready-a">Ⓐ</span> <span>JOIN A ROOM</span></button>
          <button class="ready-start" type="button"><span class="ready-a">Ⓐ</span> <span class="ready-action-label">START GAME</span></button>
        </footer>
      </section>
    `
    host.appendChild(this.overlay)

    this.nameEl = this.overlay.querySelector('.ready-name') as HTMLElement
    this.manifestEl = this.overlay.querySelector('.ready-manifest') as HTMLElement
    this.bylineEl = this.overlay.querySelector('.ready-byline') as HTMLElement
    this.statusEl = this.overlay.querySelector('.ready-status') as HTMLElement
    this.statusDetailEl = this.overlay.querySelector('.ready-status-detail') as HTMLElement
    this.factsEl = this.overlay.querySelector('.ready-facts') as HTMLElement
    this.controlsEl = this.overlay.querySelector('.ready-controls') as HTMLElement
    this.capabilitiesEl = this.overlay.querySelector('.ready-capabilities') as HTMLElement
    this.gridEl = this.overlay.querySelector('.ready-grid') as HTMLElement
    this.roomsEl = this.overlay.querySelector('.ready-rooms') as HTMLElement
    this.roomListEl = this.overlay.querySelector('.ready-room-list') as HTMLElement
    this.roomCountEl = this.overlay.querySelector('.ready-room-count') as HTMLElement
    this.joinBtn = this.overlay.querySelector('.ready-join') as HTMLButtonElement
    this.startBtn = this.overlay.querySelector('.ready-start') as HTMLButtonElement
    this.cancelBtn = this.overlay.querySelector('.ready-cancel') as HTMLButtonElement

    this.selected = this.startBtn

    for (const button of [this.joinBtn, this.startBtn]) {
      button.addEventListener('focus', () => this.select(button))
      button.addEventListener('click', () => { this.select(button); this.confirm() })
    }
    this.cancelBtn.addEventListener('click', () => this.close(true))
    this.overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.close(true)
        return
      }
      if (event.key !== 'Tab') return
      const focusable = [this.cancelBtn, this.joinBtn, this.startBtn].filter(button => !button.disabled && !button.hidden)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    })
  }

  get isOpen(): boolean { return this._open }

  open(game: Game): void {
    this.cancelPendingFocus()
    const wasOpen = this._open
    this.game = game
    if (!wasOpen) {
      const active = document.activeElement
      this.previousFocus = active instanceof HTMLElement && !this.overlay.contains(active) ? active : null
    }
    this.overlay.style.setProperty('--accent', game.accent || '#7cf3ff')
    this.nameEl.textContent = game.name
    this.manifestEl.textContent = `MANIFEST V${game.manifestVersion ?? 1}`
    this.bylineEl.textContent = [game.developer, ...(game.genres ?? []).slice(0, 3)].filter(Boolean).join(' · ') || 'GAMESTR ARCADE'

    const status = readyStatusFor(game)
    this.statusEl.dataset.tone = status.tone
    ;(this.statusEl.querySelector('.ready-status-label') as HTMLElement).textContent = status.label
    this.statusDetailEl.textContent = status.detail
    this.statusDetailEl.setAttribute('role', 'status')
    this.setAction(game.cabinetInstall === 'available' ? 'INSTALL ON THIS ARCADE' : game.playOnActivate ? 'PLAY NOW' : 'START GAME')
    this.startBtn.disabled = status.tone === 'blocked'

    const joinable = !!game.publicRooms && !!this.opts.onJoin && status.tone !== 'blocked' && game.cabinetInstall !== 'available'
    this.joinBtn.hidden = !joinable
    this.roomsEl.hidden = !joinable
    this.gridEl.classList.toggle('has-rooms', joinable)
    this.select(this.startBtn)
    this.stopRooms?.()
    this.stopRooms = joinable ? watchRooms(game.publicRooms!, state => this.renderRooms(state)) : null

    const facts = [
      playerLabel(game),
      game.sessionMinutes ? `~${game.sessionMinutes} MIN` : undefined,
      game.ageRating ? `RATING ${game.ageRating}` : undefined,
      game.rewardRules?.enabled ? game.rewardRules.label || 'REWARDS ENABLED' : undefined,
    ].filter((v): v is string => !!v)
    this.factsEl.replaceChildren(...facts.map(value => this.chip(value)))
    this.renderList(this.controlsEl, controlsFor(game))
    this.renderList(this.capabilitiesEl, capabilitiesFor(game))

    this._open = true
    if (!wasOpen) {
      this.inerted = Array.from(this.overlay.parentElement?.children ?? [])
        .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== this.overlay && !element.inert)
    }
    for (const element of this.inerted) element.inert = true
    this.overlay.inert = false
    this.overlay.classList.add('is-open')
    this.overlay.setAttribute('aria-hidden', 'false')
    this.focusTimer = window.setTimeout(() => {
      this.focusTimer = null
      if (!this._open || !this.overlay.isConnected || this.overlay.inert) return
      ;(this.startBtn.disabled ? this.cancelBtn : this.startBtn).focus()
    }, 0)
  }

  confirm(): void {
    if (!this._open || !this.game || this.startBtn.disabled) return
    const game = this.game
    if (game.cabinetInstall === 'available' && this.opts.onInstall) {
      void this.install(game)
      return
    }
    const join = this.selected === this.joinBtn && !this.joinBtn.hidden
    this.close(false)
    if (join) this.opts.onJoin!(game)
    else this.opts.onConfirm(game)
  }

  /** Step between the actions. Returns false when there is only one. */
  move(delta: 1 | -1): boolean {
    if (!this._open || this.joinBtn.hidden) return false
    const next = delta < 0 ? this.joinBtn : this.startBtn
    if (next === this.selected) return false
    // The focus queued by open() would put the selection back on Start.
    this.cancelPendingFocus()
    next.focus()
    this.select(next)
    return true
  }

  close(notify = true): void {
    if (this.installing) return
    this.cancelPendingFocus()
    if (!this._open) return
    this._open = false
    this.stopRooms?.()
    this.stopRooms = null
    this.overlay.classList.remove('is-open')
    this.overlay.setAttribute('aria-hidden', 'true')
    this.overlay.inert = true
    for (const element of this.inerted) element.inert = false
    this.inerted = []
    this.game = null
    if (this.previousFocus?.isConnected && !this.previousFocus.closest('[inert]')) this.previousFocus.focus()
    this.previousFocus = null
    if (notify) this.opts.onCancel?.()
  }

  private select(button: HTMLButtonElement): void {
    this.selected = button
    for (const each of [this.joinBtn, this.startBtn]) each.classList.toggle('is-selected', each === button)
  }

  private renderRooms({ status, rooms }: RoomsState): void {
    const lines = rooms.slice(0, SHOWN_ROOMS).map(room => {
      const li = document.createElement('li')
      const title = document.createElement('strong')
      title.textContent = `${room.arena} · ${room.riders}/${room.seats}`
      const detail = document.createElement('span')
      detail.textContent = `${room.mode} · ${room.build}`
      li.append(title, detail)
      return li
    })
    if (!rooms.length) {
      const li = document.createElement('li')
      li.textContent = status === 'live' ? 'NONE LISTED RIGHT NOW'
        : status === 'connecting' ? 'LOOKING FOR ROOMS…' : 'CANNOT REACH THE ROOM LIST'
      lines.push(li)
    }
    this.roomCountEl.textContent = rooms.length ? ` · ${rooms.length}` : ''
    this.roomListEl.replaceChildren(...lines)
  }

  private setAction(label: string): void {
    const action = this.startBtn.querySelector('.ready-action-label')!
    action.textContent = label
  }

  private async install(game: Game): Promise<void> {
    this.installing = true
    this.startBtn.disabled = true
    this.cancelBtn.disabled = true
    this.setAction('INSTALLING…')
    this.statusDetailEl.textContent = game.kind === 'appimage'
      ? 'Downloading and installing the game…' : 'Copying the game to this arcade.'
    try {
      await this.opts.onInstall!(game)
      this.open(game)
    } catch (error) {
      this.setAction('RETRY INSTALL')
      this.statusDetailEl.textContent = game.kind === 'appimage' && error instanceof Error
        ? error.message : 'Installation failed. Check available storage and try again.'
      this.startBtn.disabled = false
      this.startBtn.focus()
    } finally {
      this.installing = false
      this.cancelBtn.disabled = false
    }
  }

  private cancelPendingFocus(): void {
    if (this.focusTimer === null) return
    window.clearTimeout(this.focusTimer)
    this.focusTimer = null
  }

  private chip(value: string): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'ready-fact'
    chip.textContent = value
    return chip
  }

  private renderList(host: HTMLElement, values: string[]): void {
    host.replaceChildren(...values.map(value => {
      const li = document.createElement('li')
      li.textContent = value
      return li
    }))
  }
}
