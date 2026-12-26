#!/usr/bin/env node
import {controllerProfileFromGameDefinition, isControllerSpec, GAME_DEFINITION_MAX_BYTES} from '@forgesworn/joystick-protocol'

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const schemaPath = join(root, 'schemas', 'game-manifest-v2.schema.json')
const roots = process.argv.slice(2).map(path => resolve(path))
if (!roots.length) roots.push(join(root, 'games'), join(root, 'examples', 'games'), join(root, 'src', 'web', 'cabinet', 'games'))

const schema = JSON.parse(await readFile(schemaPath, 'utf8'))
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false })
addFormats(ajv)
const validate = ajv.compile(schema)

let checked = 0
const failures = []

for (const gamesRoot of roots) {
  let entries = []
  try {
    entries = await readdir(gamesRoot, { withFileTypes: true })
  } catch (error) {
    failures.push(`${gamesRoot}: ${error.message}`)
    continue
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(gamesRoot, entry.name, 'game.json')
    let manifest
    try {
      manifest = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      failures.push(`${path}: ${error.message}`)
      continue
    }

    // The runtime remains backwards compatible; schema enforcement starts only
    // when a manifest explicitly opts into the v2 contract.
    if (manifest.manifestVersion !== 2) continue
    checked += 1
    // The portable reader needs a web address, which a native game may not have.
    const controller = manifest.controller
    const validProfile = controller?.profile === undefined || (controller.phoneProtocol === 'joystick-pipe-v1'
      ? isControllerSpec(controller.profile)
      : controllerProfileFromGameDefinition(manifest))
    if (new TextEncoder().encode(JSON.stringify(manifest)).length > GAME_DEFINITION_MAX_BYTES || !validProfile) {
      failures.push(`${path}: invalid or oversized game/controller definition`)
      continue
    }
    if (!validate(manifest)) {
      for (const issue of validate.errors ?? []) {
        failures.push(`${path}${issue.instancePath || '/'} ${issue.message}`)
      }
    }
    if (manifest.conferenceFallback === true) {
      if (manifest.network !== 'optional' && manifest.network !== 'offline') {
        failures.push(`${path}/conferenceFallback requires network to be optional or offline`)
      }
      const hasDeclaredExec = typeof manifest.exec === 'string' && manifest.exec.length > 0
      const hasLocalSite = await stat(join(gamesRoot, entry.name, 'site', 'index.html'))
        .then(info => info.isFile())
        .catch(() => false)
      if (!hasDeclaredExec && !hasLocalSite) {
        failures.push(`${path}/conferenceFallback requires exec or a local site/index.html`)
      }
    }
  }
}

if (failures.length) {
  console.error(`Manifest validation failed:\n${failures.map(line => `  - ${line}`).join('\n')}`)
  process.exitCode = 1
} else {
  console.log(`Validated ${checked} manifest v2 file${checked === 1 ? '' : 's'}.`)
}
