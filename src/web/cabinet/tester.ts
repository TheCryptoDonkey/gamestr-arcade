import { el } from './dom'
import { addTile, MAX_TILE_BYTES, removeTiles, testTiles } from './tiles'

/** The button and page that only the web cabinet has. */
export function mountTester(): void {
  const opener = el('button', 'wc-tester-open', 'Test cabinet')
  opener.type = 'button'

  const dialog = el('dialog', 'web-cabinet wc-tester')
  dialog.setAttribute('aria-labelledby', 'wc-tester-title')
  const title = el('h2', '', 'Test cabinet')
  title.id = 'wc-tester-title'

  const picker = el('input')
  picker.type = 'file'
  picker.accept = '.json,application/json'
  picker.id = 'wc-tile'
  const label = el('label', 'wc-button', 'Add a tile (game.json)')
  label.htmlFor = picker.id
  const status = el('p', 'wc-status')
  status.setAttribute('role', 'status')
  const tiles = testTiles()
  status.textContent = tiles.length ? `Your tiles: ${tiles.map(tile => tile.name).join(', ')}` : 'You have not added a tile.'

  picker.onchange = async () => {
    const file = picker.files?.[0]
    picker.value = ''
    if (!file) return
    try {
      if (file.size > MAX_TILE_BYTES) throw new Error('That file is too large to be a game.json.')
      addTile(await file.text())
      window.location.reload()
    } catch (error) { status.textContent = error instanceof Error ? error.message : String(error) }
  }

  const remove = el('button', 'wc-button', 'Remove my tiles')
  remove.type = 'button'
  remove.hidden = !tiles.length
  remove.onclick = () => { removeTiles(); window.location.reload() }
  const close = el('button', 'wc-button', 'Close')
  close.type = 'button'
  close.onclick = () => dialog.close()

  const actions = el('div', 'wc-actions')
  actions.append(label, picker, remove, close)
  dialog.append(
    title,
    el('p', '', 'This is the arcade’s own screen, running in a web page.'),
    el('p', '', 'Real here: the menus, controllers, phone pairing, player sign-in, scores and public rooms.'),
    el('p', '', 'Not here: native games. A test screen opens instead and shows what the game would receive. Some web games only open in their own tab.'),
    el('p', '', 'Games opened here do not receive your player sign-in or the arcade’s wallet.'),
    el('p', '', 'A tile you add stays in this browser. It is not uploaded.'),
    status,
    actions,
  )
  opener.onclick = () => dialog.showModal()
  // Otherwise the next Enter would open this page again instead of the game.
  dialog.onclose = () => document.getElementById('app')?.focus()
  document.body.append(opener, dialog)
}
