import { stillImage } from '../../renderer/src/ui/art'
import { DPAD, stickDirectionsFor } from '../../shared/gamepad'
import { gamePhoneSpec } from '../../shared/phone-specs'
import type { PhoneSnapshot } from '../../shared/phone-input'
import { takesPhonePipe, type Game } from '../../shared/types'
import { el } from './dom'

/** Slot names in the order of the standard controller's buttons. */
const BUTTONS = ['A', 'B', 'X', 'Y', 'L1', 'R1', 'L2', 'R2', 'select', 'start'] as const
/** The d-pad follows the sticks and Guide on a standard controller. */
const DIRECTIONS = [['dpadU', '↑', 0, -1], ['dpadD', '↓', 0, 1], ['dpadL', '←', -1, 0], ['dpadR', '→', 1, 0]] as const
const KEYS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
}
/** Share of the field crossed each second with the stick held fully over. */
const SPEED = 0.6

interface Readout { element: HTMLElement; show(axes: readonly number[], pressed: (index: number) => boolean): void }

/** The sticks in use and a row of buttons that light up. */
function readout(labels: { left?: string; right?: string; buttons: { index: number; text: string }[] }): Readout {
  const element = el('div', 'wc-readout')
  const sticks = [labels.left, labels.right].map(label => {
    if (label === undefined) return null
    const stick = el('div', 'wc-stick')
    const knob = el('i')
    stick.append(knob)
    const group = el('div', 'wc-stick-group')
    group.append(stick, el('span', '', label))
    element.append(group)
    return knob
  })
  const row = el('ul', 'wc-buttons')
  const chips = labels.buttons.map(({ index, text }) => {
    const chip = el('li', '', text)
    row.append(chip)
    return { index, chip }
  })
  element.append(row)
  return {
    element,
    show(axes, pressed) {
      sticks.forEach((knob, side) => {
        if (knob) knob.style.transform = `translate(${(axes[side * 2] ?? 0) * 100}%, ${(axes[side * 2 + 1] ?? 0) * 100}%)`
      })
      for (const { index, chip } of chips) chip.classList.toggle('is-pressed', pressed(index))
    },
  }
}

/** Shows what the arcade would hand to a native game, and moves a marker with it. */
export function createTestGame(game: Game, join: boolean): {
  element: HTMLElement
  onKey(event: KeyboardEvent): void
  update(pads: Gamepad[], phone: PhoneSnapshot): void
} {
  const element = el('div', 'wc-test')
  const field = el('div', 'wc-field')
  const hero = stillImage(game.hero)
  const picture = hero || game.logo
  if (picture) field.style.setProperty('--picture', `url(${JSON.stringify(picture)})`)
  field.classList.toggle('is-logo', !hero && !!picture)
  const marker = el('i', 'wc-marker')
  field.append(marker, el('p', '', 'Move the marker with a phone, a controller or the arrow keys.'))

  const usesPhone = takesPhonePipe(game)
  const slots = (game.controller?.profile ?? gamePhoneSpec).slots
  const phoneStatus = el('p', 'wc-status')
  const phoneReadout = readout({
    left: slots.joyL && (slots.joyL.label ?? 'Left stick'),
    right: slots.joyR && (slots.joyR.label ?? 'Right stick'),
    buttons: [
      ...BUTTONS.map((slot, index) => ({ slot, index, name: slot as string })),
      ...DIRECTIONS.map(([slot, name], index) => ({ slot, index: DPAD.UP + index, name })),
    ].flatMap(({ slot, index, name }) => slots[slot]
      ? [{ index, text: slots[slot].label ? `${name} · ${slots[slot].label}` : name }] : []),
  })
  const phonePanel = el('section', 'wc-panel wc-phone')
  phonePanel.append(el('h2', '', 'Phone'), phoneStatus, phoneReadout.element)

  const padStatus = el('p', 'wc-status')
  const padReadout = readout({
    left: 'Left stick', right: 'Right stick', buttons: BUTTONS.map((slot, index) => ({ index, text: slot })),
  })
  const padPanel = el('section', 'wc-panel wc-pad')
  padPanel.append(el('h2', '', 'Controller'), padStatus, padReadout.element)

  const launch = el('section', 'wc-panel wc-launch')
  const facts = el('dl')
  const args = (join ? game.publicRooms?.joinArgs : game.args) ?? []
  for (const [name, value] of [
    ['Opened with', join ? 'Join a room' : 'Start game'],
    ['Would run', [game.exec, ...args].join(' ')],
    ['Player data', game.sessionData ? `New folder each time, in ${game.sessionData.env}` : 'Kept between players'],
    ['To close', 'Esc, Guide, or View and Menu together. The phone cannot close a native game.'],
  ]) facts.append(el('dt', '', name), el('dd', '', value))
  launch.append(el('h2', '', 'Launch'), facts)

  const panels = el('div', 'wc-panels')
  panels.append(phonePanel, padPanel, launch)
  element.append(field, panels)

  const held = new Set<string>()
  const position = [0.5, 0.5]
  let last = performance.now()

  return {
    element,
    onKey(event) {
      if (!(event.key in KEYS)) return
      event.preventDefault()
      if (event.type === 'keydown') held.add(event.key)
      else held.delete(event.key)
    },
    update(pads, phone) {
      const now = performance.now()
      const seconds = Math.min(now - last, 100) / 1000
      last = now
      const connected = usesPhone && phone.connected
      phoneStatus.textContent = !usesPhone ? 'This tile does not take a phone.'
        : connected ? 'Connected' : 'No phone. Go back, then choose Pair phone.'
      phoneReadout.show(connected ? phone.axes : [], index => connected && !!phone.buttons[index])

      const pad = pads[0]
      padStatus.textContent = pad ? pad.id : 'None found. Press a button on it.'
      padReadout.show(pad?.axes ?? [], index => pads.some(each => each.buttons[index]?.pressed))

      let [x, y] = connected ? phone.axes : [0, 0]
      if (connected && !x && !y) DIRECTIONS.forEach(([, , across, down], index) => {
        if (phone.buttons[DPAD.UP + index]) { x += across; y += down }
      })
      if (!x && !y && pad && Object.values(stickDirectionsFor(pad)).some(Boolean)) [x, y] = pad.axes
      if (!x && !y) for (const key of held) { x += KEYS[key][0]; y += KEYS[key][1] }
      position[0] = Math.min(1, Math.max(0, position[0] + x * SPEED * seconds))
      position[1] = Math.min(1, Math.max(0, position[1] + y * SPEED * seconds))
      marker.style.left = `${position[0] * 100}%`
      marker.style.top = `${position[1] * 100}%`
    },
  }
}
