#!/usr/bin/env node
import { readFile, readdir, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const editions = JSON.parse(await readFile(resolve(projectRoot, 'web.editions.json'), 'utf8'))
const editionKey = process.env.GAMESTR_WEB_EDITION ?? 'gamestr'
const edition = editions[editionKey]
if (!edition) throw new Error(`unknown GAMESTR_WEB_EDITION: ${editionKey}`)
const outputDirectory = process.env.GAMESTR_WEB_OUT_DIR ?? edition.outDir
const root = pathToFileURL(`${resolve(projectRoot, outputDirectory)}/`)
const webOrigin = (process.env.GAMESTR_WEB_ORIGIN ?? edition.defaultOrigin).replace(/\/$/, '')
const fail = message => { throw new Error(`web build validation failed: ${message}`) }
const read = path => readFile(new URL(path, root), 'utf8')

const [html, manifest, catalogue] = await Promise.all([
  read('index.html'),
  read('manifest.webmanifest').then(JSON.parse),
  read('catalogue.json').then(JSON.parse),
])

if (!Array.isArray(catalogue)) fail('catalogue must be an array')
if (edition.gameSlugs) {
  if (JSON.stringify(catalogue.map(game => game.slug)) !== JSON.stringify(edition.gameSlugs)) fail(`catalogue must exactly match the ${editionKey} edition allow-list`)
} else if (catalogue.length < 10) fail('catalogue must contain at least ten games')
const slugs = new Set()
for (const game of catalogue) {
  if (!game || typeof game !== 'object') fail('catalogue entries must be objects')
  if (!/^[a-z0-9-]+$/.test(game.slug) || slugs.has(game.slug)) fail(`invalid or duplicate slug: ${game.slug}`)
  slugs.add(game.slug)
  if (game.slug === 'payment-lab') fail('operator diagnostics must never enter the public catalogue')
  if (typeof game.url !== 'string' || !game.url.startsWith('https://')) fail(`${game.slug} needs an HTTPS URL`)
  if (!game.hero && !game.logo) fail(`${game.slug} needs visible artwork`)
  for (const asset of [game.hero, game.logo].filter(value => typeof value === 'string' && value.startsWith('/'))) {
    await stat(new URL(asset.slice(1), root)).catch(() => fail(`${game.slug} local artwork is missing: ${asset}`))
  }
  if (!Array.isArray(game.genres) || game.genres.length === 0) fail(`${game.slug} needs genres`)
  const routeHtml = await read(`game/${game.slug}/index.html`).catch(() => fail(`prerendered game route is missing: ${game.slug}`))
  if (!routeHtml.includes(`${webOrigin}/game/${game.slug}/`) || !routeHtml.includes(`<title>${game.name} - ${edition.titleSuffix}</title>`)) fail(`game route metadata is invalid: ${game.slug}`)
}
if (!catalogue.some(game => game.featured) || !catalogue.some(game => game.trending) || !catalogue.some(game => game.newRelease)) {
  fail('editorial featured, trending, and new collections must all be populated')
}

if (!html.includes('Content-Security-Policy') || !html.includes("script-src 'self'")) fail('strict script CSP is missing')
if (!html.includes('upgrade-insecure-requests')) fail('production HTTPS upgrade policy is missing')
const phoneHtml = await read('phone-pair/index.html').catch(() => fail('phone pairing companion is missing'))
if (!phoneHtml.includes("script-src 'self'") || !phoneHtml.includes('no-referrer') || /<script\b(?![^>]*\bsrc=)[^>]*>/i.test(phoneHtml)) fail('phone pairing requires external scripts and no-referrer under strict CSP')
if (!html.includes('manifest.webmanifest')) fail('PWA manifest link is missing')
if (!html.includes(`data-web-edition="${editionKey}"`) || !html.includes(`<title>${edition.siteTitle}</title>`)) fail('edition metadata is missing')
if (manifest.display !== 'standalone' || manifest.start_url !== '/') fail('PWA manifest is not installable')
if (manifest.name !== edition.pwaName || manifest.theme_color !== edition.themeColor) fail('PWA edition branding is invalid')
for (const icon of manifest.icons ?? []) {
  await stat(new URL(icon.src.replace(/^\//, ''), root)).catch(() => fail(`manifest icon is missing: ${icon.src}`))
}
await stat(new URL('sw.js', root)).catch(() => fail('service worker is missing'))
for (const route of ['scores', 'developers']) await stat(new URL(`${route}/index.html`, root)).catch(() => fail(`prerendered route is missing: ${route}`))
const schema = await read('schemas/game-manifest-v2.schema.json').then(JSON.parse).catch(() => fail('Manifest v2 schema is missing'))
if (schema?.$schema !== 'https://json-schema.org/draft/2020-12/schema' || schema?.properties?.manifestVersion?.const !== 2) fail('Manifest v2 schema is not canonical')

const reviewHtml = await read('definitions/600/index.html')
if (!reviewHtml.includes("script-src 'self'") || /<script\b(?![^>]*\bsrc=)[^>]*>/i.test(reviewHtml)) fail('definition review must use external scripts under strict CSP')
for (const file of ['preview.js', 'preview.css']) await stat(new URL(`definitions/600/${file}`, root)).catch(() => fail(`definition review asset is missing: ${file}`))
const definitions = await read('definitions/600/games.json').then(JSON.parse)
if (JSON.stringify(definitions.map(game => game.slug)) !== JSON.stringify(editions['600'].gameSlugs)) fail('definition review must contain the four 600 games')
for (const definition of definitions) {
  const published = await read(`definitions/600/drafts/${definition.slug}/game.json`)
  const source = await readFile(resolve(projectRoot, 'examples/game-definitions/600', definition.slug, 'game.json'), 'utf8')
  if (published !== source || JSON.stringify(JSON.parse(published)) !== JSON.stringify(definition.draft)) fail(`${definition.slug} review download differs from its source`)
  const live = catalogue.find(game => game.slug === definition.slug)
  if (definition.livePhone !== Boolean(live?.phoneController)) fail(`${definition.slug} review must preserve the live compatibility status`)
}

const cabinetHtml = await read('cabinet/index.html').catch(() => null)
if (cabinetHtml !== null) {
  if (editionKey !== 'gamestr') fail('the web cabinet belongs to the gamestr edition only')
  if (!cabinetHtml.includes('noindex')) fail('the web cabinet must stay out of search engines')
  if (!cabinetHtml.includes("script-src 'self'") || /<script\b(?![^>]*\bsrc=)[^>]*>/i.test(cabinetHtml)) fail('the web cabinet must use external scripts under strict CSP')
  if (html.includes('/cabinet')) fail('public pages must not link to the web cabinet')
  const { config, games } = await read('cabinet/games.json').then(JSON.parse)
  if ('webln' in config || 'donation' in config) fail('the web cabinet must not carry payment settings')
  for (const game of games) {
    if (game.kind !== 'web' || 'exec' in game || game.operatorOnly) fail(`${game.id} does not belong on the web cabinet`)
    for (const asset of [game.hero, game.logo].filter(value => value?.startsWith('/'))) {
      await stat(new URL(asset.slice(1), root)).catch(() => fail(`${game.id} web cabinet artwork is missing: ${asset}`))
    }
  }
}

const assetFiles = await readdir(new URL('assets/', root))
const initialScripts = new Set(Array.from(html.matchAll(/\b(?:src|href)="\/assets\/([^"?]+\.js)(?:\?[^\"]*)?"/g), match => match[1]))
if (initialScripts.size === 0) fail('initial JavaScript entry is missing')
for (const name of assetFiles.filter(name => name.endsWith('.js') && !name.endsWith('.js.map'))) {
  const info = await stat(new URL(`assets/${name}`, root))
  if (initialScripts.has(name) && info.size > 150_000) fail(`initial JavaScript exceeds 150 KB: ${name}`)
  const source = await read(`assets/${name}`)
  if (source.includes('require(')) fail(`browser script contains a CommonJS runtime dependency: ${name}`)
}

console.log(`Validated ${editionKey} web build: ${catalogue.length} games, canonical submission schema, installable PWA, bounded initial script, strict script CSP.`)
