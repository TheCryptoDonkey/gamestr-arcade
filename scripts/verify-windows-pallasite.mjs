import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { playHangOnFren } from './play-hang-on-fren.mjs'
import { playPallasiteBooth } from './play-pallasite-booth.mjs'
import { NO_DEMO_MS, settingsWithoutDemo } from './settings-without-demo.mjs'

assert.equal(process.platform, 'win32')
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const executable = resolve(process.argv[2])
const root = resolve(process.argv[3])
const player = join(process.env.LOCALAPPDATA, 'Programs', 'Pallasite', 'Pallasite.exe')
// The runner draws the games with SwiftShader (software WebGL) on four vCPUs.
// While a game is busy, the arcade and the game can drop to two or three frames
// a second. Waits that usually take seconds have run past 30 s, and stretches
// of this check past two minutes, before finishing normally. Playwright's 30 s
// default failed those runs although nothing was stuck, so every wait here gets
// this longer default, and any wait over 20 s is logged to show the margin.
const SLOW_RENDER_TIMEOUT = 240_000
const SLOW_WAIT_LOG_MS = 20_000

function powershell(code, extraEnv = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], {
    encoding: 'utf8', env: { ...process.env, GAMESTR_TEST_PLAYER: player, ...extraEnv },
  }).trim()
}

async function until(check, message, timeout = 45_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(350)
  }
  throw new Error(message)
}

assert((await lstat(executable)).isFile())

// Timeout diagnostics. When a wait for the arcade or a game times out, record
// what the app looked like before it closes, then keep waiting a while longer
// to tell a slow step from a stuck one. Everything lands in
// <root>/offline-diagnostics for the workflow to keep.
const startedAt = Date.now()
const diagnosticsDir = join(root, 'offline-diagnostics')
const active = { app: null, name: null }
let diagnosisCount = 0

function step(message) {
  console.log(`[+${((Date.now() - startedAt) / 1000).toFixed(1)}s] ${message}`)
}

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: label }), ms) }),
  ])
}

function probePage() {
  return new Promise(resolve => {
    let frames = 0
    let ticks = 0
    const until = performance.now() + 2000
    const frame = () => { frames++; if (performance.now() < until) requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    const timer = setInterval(() => { ticks++ }, 100)
    setTimeout(() => {
      clearInterval(timer)
      const visibleDialogs = [...document.querySelectorAll('[role="dialog"], dialog[open]')]
        .filter(element => element.checkVisibility?.() ?? true)
        .map(element => element.getAttribute('aria-label') ?? element.id ?? element.className)
      resolve({
        frames, ticks,
        visibility: document.visibilityState,
        focus: document.hasFocus(),
        phase: document.body?.dataset.phase ?? null,
        neonPhase: document.body?.dataset.neonPhase ?? null,
        dialogs: visibleDialogs.slice(0, 6),
        activeElement: document.activeElement ? `${document.activeElement.tagName}#${document.activeElement.id}.${document.activeElement.className}`.slice(0, 120) : null,
      })
    }, 2100)
  })
}

async function diagnose(app, locator) {
  const tag = `${active.name ?? 'app'}-${++diagnosisCount}`
  await mkdir(diagnosticsDir, { recursive: true })
  const report = { tag, atSeconds: (Date.now() - startedAt) / 1000, locator: String(locator) }
  report.target = await withTimeout(locator.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      box: [box.x, box.y, box.width, box.height].map(Math.round),
      display: style.display, visibility: style.visibility, opacity: style.opacity,
      hidden: element.hidden, inert: Boolean(element.closest('[inert]')),
      ariaHidden: Boolean(element.closest('[aria-hidden="true"]')),
    }
  })), 5000, 'target').catch(error => ({ error: error.message }))
  report.main = await withTimeout(app.evaluate(({ BrowserWindow, webContents }) => ({
    windows: BrowserWindow.getAllWindows().map(window => ({
      id: window.id, title: window.getTitle(), visible: window.isVisible(), minimized: window.isMinimized(),
      focused: window.isFocused(), bounds: window.getBounds(), children: window.contentView.children.length,
    })),
    contents: webContents.getAllWebContents().map(contents => ({
      id: contents.id, type: contents.getType(), url: contents.getURL().slice(0, 100), focused: contents.isFocused(),
      throttling: contents.getBackgroundThrottling(), crashed: contents.isCrashed(), loading: contents.isLoading(),
    })),
  })), 5000, 'main').catch(error => ({ error: error.message }))
  report.pages = []
  for (const page of app.windows()) {
    report.pages.push({
      url: page.url().slice(0, 100),
      probe: await withTimeout(page.evaluate(probePage), 8000, 'probe').catch(error => ({ error: error.message })),
    })
  }
  const captures = await withTimeout(app.evaluate(async ({ webContents }) => {
    const shots = []
    for (const contents of webContents.getAllWebContents()) {
      try {
        const image = await contents.capturePage()
        shots.push({ id: contents.id, png: image.isEmpty() ? null : image.toPNG().toString('base64') })
      } catch (error) {
        shots.push({ id: contents.id, error: String(error) })
      }
    }
    return shots
  }), 15000, 'capture').catch(error => ({ error: error.message }))
  if (Array.isArray(captures)) {
    report.captures = []
    for (const shot of captures) {
      if (shot.png) await writeFile(join(diagnosticsDir, `${tag}-contents-${shot.id}.png`), Buffer.from(shot.png, 'base64'))
      report.captures.push({ id: shot.id, saved: Boolean(shot.png), error: shot.error })
    }
  } else {
    report.captures = captures
  }
  try {
    report.desktop = JSON.parse(powershell(`
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
      $bitmap.Save($env:GAMESTR_DIAG_PNG)
      $windows = @(Get-Process | Where-Object { $_.MainWindowHandle.ToInt64() -ne 0 } |
        ForEach-Object { @{ name = $_.ProcessName; title = $_.MainWindowTitle } })
      @{ screen = "$($bounds.Width)x$($bounds.Height)"; windows = $windows } | ConvertTo-Json -Compress -Depth 3
    `, { GAMESTR_DIAG_PNG: join(diagnosticsDir, `${tag}-desktop.png`) }))
  } catch (error) {
    report.desktop = { error: error.message }
  }
  await writeFile(join(diagnosticsDir, `${tag}.json`), JSON.stringify(report, null, 2))
  console.log('TIMEOUT DIAGNOSIS', JSON.stringify(report))
}

async function waitVisible(locator, timeout) {
  const began = Date.now()
  try {
    await locator.waitFor(timeout === undefined ? undefined : { timeout })
    const waited = Date.now() - began
    if (waited > SLOW_WAIT_LOG_MS) console.log('SLOW WAIT', JSON.stringify({ locator: String(locator), waitedMs: waited }))
  } catch (error) {
    if (error?.name !== 'TimeoutError' || !active.app) throw error
    await diagnose(active.app, locator).catch(failure => console.error('Diagnosis failed', failure))
    const resumed = Date.now()
    const late = await locator.waitFor({ timeout: 60_000 }).then(() => true, () => false)
    console.log('TIMEOUT FOLLOW-UP', JSON.stringify({ locator: String(locator), arrivedLater: late, waitedMs: Date.now() - resumed }))
    throw error
  }
}

async function openArcade(name) {
  const profile = join(root, `pallasite ${name} profile`)
  const env = { ...process.env, ARCADE_KIOSK: '0', ARCADE_CONFIG: await settingsWithoutDemo(executable, profile) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ARCADE_GAMES_DIR
  const app = await electron.launch({
    executablePath: executable,
    args: [
      '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling', '--user-data-dir=' + profile,
    ],
    env, timeout: 60_000,
  })
  app.process().once('exit', (code, signal) => console.log(`Gamestr ${name} process exited`, { code, signal }))
  app.process().stderr?.on('data', data => process.stderr.write(data))
  try {
    await app.context().addInitScript(() => {
      if (location.hostname === '127.0.0.1') localStorage.setItem('pallasite:quality', 'low')
    })
    active.app = app
    active.name = name
    app.context().setDefaultTimeout(SLOW_RENDER_TIMEOUT)
    const page = await app.firstWindow()
    page.once('crash', () => console.error(`Gamestr ${name} shell renderer crashed`))
    page.on('pageerror', error => console.error(`Gamestr ${name} shell renderer`, error.message))
    await waitForCabinet(page)
    const details = await app.evaluate(({ app }) => ({
      profile: app.getPath('userData'), version: app.getVersion(), executable: process.execPath,
    }))
    assert.equal(details.profile, profile)
    assert.equal(details.version, version)
    assert.equal(details.executable.toLowerCase(), executable.toLowerCase())
    assert.equal(await page.evaluate(async () => (await window.arcade.getConfig()).attractTimeoutMs), NO_DEMO_MS)
    return { app, page, profile }
  } catch (error) {
    active.app = null
    await app.close()
    throw error
  }
}

async function waitForCabinet(page) {
  // The runner can suppress compositor frames while the game view closes or
  // the shell reloads. Wait for the new catalogue DOM before using its controls.
  await page.locator('.tile-active').waitFor({ state: 'attached', timeout: SLOW_RENDER_TIMEOUT })
}

async function click(locator) {
  await waitVisible(locator)
  await locator.evaluate(button => button.click())
}

async function installFromSettings(page, label, id = 'pallasite', timeout = 240_000) {
  await page.keyboard.press('g')
  const settings = page.getByRole('dialog', { name: 'GAMES SETTINGS' })
  const status = settings.locator('.gp-local-status')
  const fail = status.filter({ hasText: /Error invoking remote method/ }).waitFor({ timeout })
    .then(async () => { throw new Error(await status.innerText()) })
  const reloaded = page.waitForEvent('domcontentloaded', { timeout })
  try {
    await Promise.all([
      Promise.race([reloaded, fail]),
      click(settings.getByRole('button', { name: label, exact: true })),
    ])
    await waitForCabinet(page)
  } catch (error) {
    const detail = await status.textContent({ timeout: 2000 }).catch(() => null)
    throw new Error(`${label} did not complete. ${detail ?? ''}`.trim(), { cause: error })
  }
  return page.evaluate(async id => (await window.arcade.listGames()).find(game => game.id === id), id)
}

async function selectGame(page, name) {
  const select = page.locator('button.dot').and(page.getByRole('button', { name: 'Select ' + name, exact: true }))
  await click(select)
}

async function openOfflineGame(app, page, name, site) {
  await selectGame(page, name)
  await click(page.getByRole('button', { name: 'Play ' + name, exact: true }))
  await waitVisible(page.locator('.ready-overlay.is-open'))
  assert.equal(await page.locator('.ready-name').textContent(), name, 'The menu opened a different game')
  const start = page.getByRole('button', { name: /start game/i })
  await waitVisible(start)
  const [game] = await Promise.all([
    app.waitForEvent('window', { predicate: view => view !== page, timeout: SLOW_RENDER_TIMEOUT }).catch(async error => {
      await diagnose(app, start).catch(failure => console.error('Diagnosis failed', failure))
      throw error
    }),
    click(start),
  ])
  game.on('pageerror', error => console.error(name + ' renderer:', error.message))
  const launchUrl = name === 'Pallasite' ? /^http:\/\/127\.0\.0\.1:\d+\/\?p1&fullfx=1$/ : /^http:\/\/127\.0\.0\.1:\d+\/$/
  await game.waitForURL(launchUrl, { waitUntil: 'commit' })
  const response = await fetch(game.url())
  assert.equal(response.status, 200)
  assert.equal(await response.text(), await readFile(join(site, 'index.html'), 'utf8'))
  return game
}

async function returnFromOfflineGame(page, game) {
  await Promise.all([game.waitForEvent('close'), page.evaluate(() => window.arcade.back())])
  await waitForCabinet(page)
}

async function checkOffline() {
  const { app, page, profile } = await openArcade('offline')
  try {
    step('Offline check started')
    const installed = await installFromSettings(page, 'Install Pallasite for offline play')
    assert.equal(installed?.cabinetInstall, 'installed')
    assert.equal(installed.network, 'offline')
    assert.equal(new URL(installed.url).search, '')
    const site = join(profile, 'cabinet-games', 'pallasite', 'site')
    assert.equal(installed.localRoot, site)
    console.log('The installed Gamestr app copied the bundled Pallasite files from Games Settings.')
    const game = await openOfflineGame(app, page, 'Pallasite', site)
    await waitVisible(game.getByText('PALLASITE · STATION 1', { exact: true }))
    step('Pallasite lobby shown')
    await playPallasiteBooth(game, click)
    console.log('Pallasite started an offline guest run from the Station 1 lobby.')
    await returnFromOfflineGame(page, game)
    step('Back from Pallasite')

    const neon = await installFromSettings(page, 'Install Neon Sentinel for offline play', 'neon-sentinel')
    step('Neon Sentinel installed')
    assert.equal(neon?.cabinetInstall, 'installed')
    assert.equal(neon.network, 'offline')
    const neonSite = join(profile, 'cabinet-games', 'neon-sentinel', 'site')
    assert.equal(neon.localRoot, neonSite)
    const neonGame = await openOfflineGame(app, page, 'Neon Sentinel', neonSite)
    step('Neon Sentinel opened')
    await waitVisible(neonGame.locator('body[data-neon-phase="title"]'))
    step('Neon Sentinel title shown')
    await neonGame.keyboard.press('Enter')
    const laterReward = neonGame.locator('#v4v-later:visible')
    const playing = neonGame.locator('body[data-neon-phase="playing"]')
    await waitVisible(laterReward.or(playing).first())
    if (await laterReward.isVisible()) await click(laterReward)
    await waitVisible(playing)
    await returnFromOfflineGame(page, neonGame)
    console.log('Neon Sentinel started an offline run and returned to the menu.')

    const fren = await installFromSettings(page, 'Install Hang On, Fren for offline play', 'hang-on-fren')
    step('Hang On, Fren installed')
    assert.equal(fren?.cabinetInstall, 'installed')
    assert.equal(fren.network, 'offline')
    const frenSite = join(profile, 'cabinet-games', 'hang-on-fren', 'site')
    assert.equal(fren.localRoot, frenSite)
    const frenGame = await openOfflineGame(app, page, 'Hang On, Fren', frenSite)
    await playHangOnFren(frenGame)
    await returnFromOfflineGame(page, frenGame)
    console.log('Hang On, Fren started an offline ride and returned to the menu.')
  } finally {
    active.app = null
    await app.close()
  }
  const restarted = await openArcade('offline')
  try {
    const games = await restarted.page.evaluate(() => window.arcade.listGames())
    assert.equal(games.find(game => game.id === 'pallasite')?.cabinetInstall, 'installed')
    assert.equal(games.find(game => game.id === 'neon-sentinel')?.cabinetInstall, 'installed')
    assert.equal(games.find(game => game.id === 'hang-on-fren')?.cabinetInstall, 'installed')
    console.log('The offline games stayed installed after restart.')
  } finally {
    active.app = null
    await restarted.app.close()
  }
}

function playerWindow() {
  const result = powershell(`
    $p = Get-Process -Name 'Pallasite' -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $env:GAMESTR_TEST_PLAYER -and $_.MainWindowHandle.ToInt64() -ne 0 } | Select-Object -First 1
    if ($p) {
      @{ id = $p.Id; title = $p.MainWindowTitle; path = $p.Path } | ConvertTo-Json -Compress
    }
    exit 0
  `)
  return result ? JSON.parse(result) : undefined
}

async function checkDesktop() {
  const { app, page } = await openArcade('desktop')
  try {
    // The publisher's setup is a much larger transfer than the local copies.
    const installed = await installFromSettings(page, 'Download and install Pallasite Desktop', 'pallasite', 600_000)
    assert.equal(installed?.kind, 'appimage')
    assert.equal(installed.exec.toLowerCase(), player.toLowerCase())
    assert((await lstat(player)).isFile())
    const gameVersion = powershell('(Get-Item -LiteralPath $env:GAMESTR_TEST_PLAYER).VersionInfo.ProductVersion')
    assert.match(gameVersion, /^0\.1\.5(?:\.|$)/)
    console.log(JSON.stringify({ installedPallasiteDesktop: player, gameVersion }))
    assert.equal(playerWindow(), undefined, 'Pallasite should launch separately after setup.')
    await selectGame(page, 'Pallasite')
    await click(page.locator('.cta[aria-label="Play now Pallasite"]'))
    assert.deepEqual(await page.locator('.ready-overlay.is-open .ready-name').allTextContents(), [],
      'Pallasite Desktop should start without a ready screen')
    const window = await until(playerWindow, 'Gamestr did not open the Pallasite Desktop window')
    assert.match(window.title, /Pallasite/i)
    const response = await fetch('http://127.0.0.1:8123/')
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Pallasite/i)
    console.log(JSON.stringify({ pallasiteDesktopOpened: window }))
    assert.equal(powershell(`
      $p = Get-Process -Id $env:GAMESTR_TEST_PID -ErrorAction SilentlyContinue
      if ($p.Path -eq $env:GAMESTR_TEST_PLAYER) { $p.CloseMainWindow() }
    `, { GAMESTR_TEST_PID: String(window.id) }), 'True')
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
      'Gamestr did not return after closing Pallasite Desktop')
    console.log('Pallasite Desktop closed and Gamestr returned to the menu.')
  } finally {
    const remaining = playerWindow()
    if (remaining) process.kill(remaining.id)
    active.app = null
    await app.close()
  }
}

const errors = []
for (const check of [checkDesktop, checkOffline]) {
  try {
    await check()
  } catch (error) {
    console.error(check.name, error)
    errors.push(error)
  }
}
if (errors.length) throw new AggregateError(errors, 'One or more Pallasite checks failed.')
