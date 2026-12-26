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
    profile: { version: 1, name: 'Paper Planes', slots: { joyL: { mode: 'xy', label: 'Fly' }, A: { label: 'Fold' }, B: { label: 'Drop' } } },
  },
  publicRooms: { kind: 30999, topic: 'paper-planes-test', relays: [ROOM_RELAY], joinArgs: ['--lobby'] },
}

/** Open the cabinet with no public network, a pretend controller and a pretend room relay. */
async function open(page: Page): Promise<{ sent: string[]; phone(frame: object): void }> {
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
  await expect(selected(page, 'Controller test')).toBeVisible()
  return { sent, phone: frame => host!.send(JSON.stringify(frame)) }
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
  const { phone } = await open(page)
  await page.getByRole('button', { name: 'Pair phone', exact: true }).click()
  await expect(page.locator('.arcade-phone-code')).toHaveText(/^[A-Z]{3} [A-Z]{3}$/)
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
  await expect(selected(page, 'Controller test')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Paper')
})

test('a file that is not a tile is refused with a reason', async ({ page }) => {
  await open(page)
  await addTile(page, { name: 'Nothing to run' })
  await expect(page.locator('.wc-tester [role="status"]')).toHaveText('The tile needs an exec or a url.')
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

test('web games open in the page where their site allows it, and as a link where it does not', async ({ page }) => {
  await open(page)
  await page.route('https://blockstr.io/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Framed game</h1>' }))
  await page.getByRole('button', { name: /Blockstr/i }).first().click()
  await expect(selected(page, 'Blockstr')).toBeVisible()
  await page.locator('.cta').click()
  await page.getByRole('button', { name: /START GAME/ }).click()
  await expect(page.frameLocator('.wc-frame').getByRole('heading', { name: 'Framed game' })).toBeVisible()
  await expect(gameScreen(page)).not.toHaveClass(/is-loading/)
  await hold(page, 1)
  await frames(page)
  await expect(gameScreen(page)).toBeVisible()
  await hold(page)
  await page.getByRole('button', { name: 'Back to the arcade' }).click()
  await expect(gameScreen(page)).toHaveCount(0)

  await addTile(page, { name: 'Closed site', url: 'https://closed.example.com/' })
  await expect(selected(page, 'Closed site')).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  const link = page.getByRole('link', { name: 'Open Closed site' })
  await expect(link).toHaveAttribute('href', 'https://closed.example.com/')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await frames(page)
  await hold(page, 1)
  await expect(gameScreen(page)).toHaveCount(0)
})
