import { defineConfig } from 'vite'
import { join } from 'node:path'
import editions from './web.editions.json'
import { webCabinetConfig } from './tools/web-cabinet-data'

const projectRoot = import.meta.dirname

/**
 * The web cabinet, for trying the arcade screen online. It is built after the
 * public site and into it, as its own build so the public pages do not change.
 */
export default defineConfig({
  cacheDir: 'node_modules/.vite-web-cabinet',
  root: join(projectRoot, 'src/web/cabinet'),
  base: '/cabinet/',
  publicDir: false,
  plugins: [{
    name: 'web-cabinet-config',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'config.json', source: JSON.stringify(await webCabinetConfig(projectRoot)) })
    },
  }],
  build: {
    outDir: join(projectRoot, process.env.GAMESTR_WEB_OUT_DIR ?? editions.gamestr.outDir, 'cabinet'),
    emptyOutDir: true,
    sourcemap: true,
    target: ['chrome107', 'edge107', 'firefox104', 'safari16.0'],
  },
})
