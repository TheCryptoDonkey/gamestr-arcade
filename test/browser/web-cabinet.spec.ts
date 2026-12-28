import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { finalizeEvent } from 'nostr-tools/pure'

const CABINET = 'http://127.0.0.1:4174/cabinet/'
const ROOM_RELAY = 'wss://rooms.example.com/'
const TILE = {
  manifestVersion: 2,
  name: 'Paper Planes',
  exec: '/usr/games/paper-planes',
  args: ['--play'],
  sessionDataEnv: 'PAPER_DATA_DIR',
  controller: {
    adapter: 'native',
    phoneProtocol: 'joystick-pipe-v1',
    profile: { version: 1, name: 'Paper Planes', slots: { joyL: { mode: 'xy', label: 'Fly' }, A: { label: 'Fold' }, B: { label: 'Drop' }, X: { label: 'Roll' } } },
  },
  publicRooms: { kind: 30999, topic: 'paper-planes-test', relays: [ROOM_RELAY], joinArgs: ['--lobby'] },
}

/** Open the cabinet with no public network, a pretend controller and a pretend room relay. */
async function open(page: Page): Promise<{ sent: string[]; hosting(): boolean; phone(frame: object): void }> {
  const sent: string[] = []
  let host: WebSocketRoute | undefined
  await page.route(url => url.hostname !== '127.0.0.1', route => { sent.push(route.request().url() + (route.request().postData() ?? '')); return route.abort() })
  await page.routeWebSocket(/^wss:/, socket => {
    const url = socket.url()
    socket.onMessage(message => {
      sent.push(String(message))
      const frame = JSON.parse(String(message))
      if (url.startsWith('wss://controller.pallasite.app/') && frame.type === 'host-join') {
        host = socket
        socket.send(JSON.stringify({ type: 'host-ready', version: 2 }))
      }
      if (url !== ROOM_RELAY || frame[0] !== 'REQ') return
      const now = Math.floor(Date.now() / 1000)
      const room = finalizeEvent({ kind: 30999, created_at: now, content: '', tags: [
        ['d', 'room-1'], ['t', 'paper-planes-test'], ['status', 'open'], ['expiration', String(now + 90)],
        ['arena', 'Kitchen'], ['mode', 'Free flight'], ['seats', '2', '8'], ['build', '1.0'],
      ] }, new Uint8Array(32).fill(7))
      socket.send(JSON.stringify(['EVENT', frame[1], room]))
      socket.send(JSON.stringify(['EOSE', frame[1]]))
    })
  })
  await page.addInitScript(() => {
    const pads: unknown[] = []
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads })
    Object.assign(window, { hold: (...pressed: number[]) => {
      pads[0] = { id: 'Desk controller', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), touched: false, value: 0 })) }
    } })
  })
  await page.goto(CABINET)
  await expect(page.locator('.arcade-player-open')).toBeVisible()
  await expect(selected(page, 'Pecking Order')).toBeVisible()
  return { sent, hosting: () => host !== undefined, phone: frame => host!.send(JSON.stringify(frame)) }
}

const hold = (page: Page, ...buttons: number[]) => page.evaluate(pressed => (window as any).hold(...pressed), buttons)
const frames = (page: Page) => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
const position = async (page: Page) => (await page.locator('.topbar-index').textContent())!
const selected = (page: Page, name: string) => page.locator('.tile-active .tile-cap', { hasText: name })
const gameScreen = (page: Page) => page.locator('.web-cabinet-game')

async function addTile(page: Page, tile: object): Promise<void> {
  await page.getByRole('button', { name: 'Test cabinet', exact: true }).click()
  await page.getByLabel('Add a tile (game.json)').setInputFiles({ name: 'game.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tile)) })
}

test('a phone drives the menus and the test game, and the menus wait behind it', async ({ page }) => {
  const { hosting, phone } = await open(page)
  await addTile(page, TILE)
  await expect(selected(page, 'Paper Planes')).toBeVisible()
  await page.getByRole('button', { name: 'Pair phone', exact: true }).click()
  await expect(page.locator('.arcade-phone-code')).toHaveText(/^[A-Z]{3} [A-Z]{3}$/)
  await expect.poll(hosting).toBe(true)
  phone({ type: 'peer-up' })
  await expect(page.getByRole('button', { name: 'Phone connected', exact: true })).toBeVisible()

  phone({ k: 'A', v: '1' })
  await expect(page.locator('.ready-overlay.is-open')).toBeVisible()
  phone({ k: 'A', v: '0' })
  await frames(page)
  phone({ k: 'A', v: '1' })
  await expect(gameScreen(page)).toBeVisible()
  phone({ k: 'A', v: '0' })
  await expect(page.locator('.wc-phone .wc-status')).toHaveText('Connected')

  const before = await position(page)
  const marker = page.locator('.wc-marker')
  const start = (await marker.boundingBox())!.x
  phone({ k: 'joyL-x', v: '1000' })
  await expect.poll(async () => (await marker.boundingBox())!.x).toBeGreaterThan(start + 40)
  phone({ k: 'B', v: '1' })
  await expect(page.locator('.wc-phone li', { hasText: /^B/ })).toHaveClass('is-pressed')
  phone({ k: 'B', v: '0' })
  phone({ k: 'X', v: '1' })
  await expect(page.locator('.wc-phone li', { hasText: /^X/ })).toHaveClass('is-pressed')
  await expect(gameScreen(page)).toBeVisible()
  await expect(page.locator('.games-panel-overlay[aria-hidden="false"], .ready-overlay.is-open')).toHaveCount(0)

  // Closing with the stick and X still held must not move or open anything behind.
  await page.keyboard.press('Escape')
  await expect(gameScreen(page)).toHaveCount(0)
  await frames(page)
  expect(await position(page)).toBe(before)
  await expect(page.locator('.games-panel-overlay[aria-hidden="false"]')).toHaveCount(0)
  phone({ k: 'X', v: '0' })
  phone({ k: 'joyL-end', v: '1' })
  await frames(page)
  phone({ k: 'joyL-x', v: '1000' })
  await expect.poll(() => position(page)).not.toBe(before)
})

test('the keyboard still chooses a game after pairing, and Cluster Flock takes the d-pad', async ({ page }) => {
  const { hosting, phone } = await open(page)
  const opener = page.locator('.arcade-phone-open')
  await opener.click()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(opener).toBeFocused()
  await opener.click()
  await expect.poll(hosting).toBe(true)
  phone({ type: 'peer-up' })
  await expect(opener).toHaveText('Phone connected')

  while (!await selected(page, 'Cluster Flock').isVisible()) {
    const before = await position(page)
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => position(page)).not.toBe(before)
  }
  await page.keyboard.press('Enter')
  await expect(page.locator('.ready-overlay.is-open')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(gameScreen(page)).toBeVisible()

  await expect(page.locator('.wc-phone .wc-stick')).toHaveCount(0)
  await expect(page.locator('.wc-phone li')).toHaveText(['A · JUMP', '↑ · UP', '↓ · DOWN', '← · LEFT', '→ · RIGHT'])
  const marker = page.locator('.wc-marker')
  const start = (await marker.boundingBox())!.x
  phone({ k: 'dpadR', v: '1' })
  await expect(page.locator('.wc-phone li', { hasText: 'RIGHT' })).toHaveClass('is-pressed')
  await expect.poll(async () => (await marker.boundingBox())!.x).toBeGreaterThan(start + 40)
  phone({ k: 'dpadR', v: '0' })
  await expect(page.locator('.wc-phone li.is-pressed')).toHaveCount(0)
})

test('a tile from a file shows its rooms, opens on its join page and never leaves the browser', async ({ page }) => {
  const { sent } = await open(page)
  await addTile(page, TILE)
  await expect(selected(page, 'Paper Planes')).toBeVisible()

  await page.keyboard.press('Enter')
  await expect(page.locator('.ready-room-list')).toContainText('Kitchen · 2/8')
  await page.getByRole('button', { name: 'JOIN A ROOM' }).click()
  await expect(page.locator('.wc-launch')).toContainText('Join a room')
  await expect(page.locator('.wc-launch')).toContainText('/usr/games/paper-planes --lobby')
  await expect(page.locator('.wc-launch')).toContainText('PAPER_DATA_DIR')
  await expect(page.locator('.wc-phone')).toContainText('A · Fold')
  await page.keyboard.press('Escape')
  await expect(gameScreen(page)).toHaveCount(0)

  // Asking the room relay for its topic is the one thing that goes out.
  expect(sent.filter(text => /paper/i.test(text)).every(text => text.startsWith('["REQ","rooms"'))).toBe(true)

  await page.getByRole('button', { name: 'Test cabinet', exact: true }).click()
  await page.getByRole('button', { name: 'Remove my tiles' }).click()
  await expect(selected(page, 'Pecking Order')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Paper')
})

test('a file that is not a tile is refused with a reason', async ({ page }) => {
  await open(page)
  await addTile(page, { name: 'A web game', url: 'https://planes.example.com/' })
  await expect(page.locator('.wc-tester [role="status"]')).toHaveText('The tile needs an exec. Web games do not run here.')
  await expect(page.getByRole('button', { name: 'Remove my tiles' })).toBeHidden()
})

test('View and Menu together close a native game, and either one alone does not', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(gameScreen(page)).toBeVisible()
  for (const button of [1, 8, 9]) {
    await hold(page, button)
    await frames(page)
    await hold(page)
    await frames(page)
    await expect(gameScreen(page)).toBeVisible()
  }
  await hold(page, 8, 9)
  await expect(gameScreen(page)).toHaveCount(0)
})

test('only the Fray games are on the cabinet', async ({ page }) => {
  await open(page)
  const seen = new Set<string>()
  for (let step = 0; step < 6; step += 1) {
    const before = await position(page)
    seen.add((await page.locator('.tile-active .tile-cap').textContent())!.trim())
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => position(page)).not.toBe(before)
  }
  expect([...seen].sort()).toEqual(['Cluster Flock', 'Pecking Order', 'Stampede'])
})

test('every game opens a controls test with its own picture', async ({ page }) => {
  await open(page)
  const pictures = new Set<string>()
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: /start game/i })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.locator('.wc-note')).toContainText('runs on an arcade cabinet')
    pictures.add(await page.locator('.wc-field').evaluate(field => /url\(.*\)/.exec(getComputedStyle(field).backgroundImage)?.[0] ?? 'none'))
    await page.keyboard.press('Escape')
    await expect(page.locator('.wc-field')).toBeHidden()
    const before = await position(page)
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => position(page)).not.toBe(before)
  }
  expect(pictures.size).toBe(3)
  expect(pictures).not.toContain('none')
})

test('the shade behind the text stays above the picture after moving to another game', async ({ page }) => {
  await open(page)
  const layers = () => page.evaluate(() => {
    const stage = [...document.querySelectorAll<HTMLElement>('.stage > *')]
    stage.forEach(layer => { layer.style.pointerEvents = 'auto' })
    return document.elementsFromPoint(200, 300).filter(layer => stage.includes(layer as HTMLElement)).map(layer => layer.classList[0])
  })
  const order = ['stage-grain', 'stage-vignette', 'hero-layer', 'hero-layer']
  expect(await layers()).toEqual(order)
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) {
    const before = await position(page)
    await page.keyboard.press(key)
    await expect.poll(() => position(page)).not.toBe(before)
    expect(await layers()).toEqual(order)
  }
})
