/**
 * gamestr-arcade - preload script.
 *
 * Runs in a sandboxed context before the renderer page loads.
 * Exposes a minimal, typed IPC surface via contextBridge.
 * Never leak Node / Electron internals to the renderer.
 */

import { contextBridge, ipcRenderer } from 'electron'
import { gamepadDiagnosticsEnabled } from '../shared/diagnostics'

contextBridge.exposeInMainWorld('arcade', {
  startPlayerPairing: () => ipcRenderer.invoke('arcade:player-start'),
  confirmPlayerPairing: () => ipcRenderer.invoke('arcade:player-confirm'),
  endPlayerSession: () => ipcRenderer.invoke('arcade:player-end'),
  onPlayerState: (cb: (state: unknown) => void) => { ipcRenderer.removeAllListeners('arcade:player-state'); ipcRenderer.on('arcade:player-state', (_event, state) => cb(state)) },
  phoneInput: (snapshot: unknown) => ipcRenderer.send('arcade:phone-input',snapshot),
  onPhoneProfile: (cb: (spec: unknown) => void) => {ipcRenderer.removeAllListeners('arcade:phone-profile');ipcRenderer.on('arcade:phone-profile',(_e,spec)=>cb(spec))},
  gamepadDiagnostics: gamepadDiagnosticsEnabled(process.env.ARCADE_GAMEPAD_DIAGNOSTICS),
  getConfig: () => ipcRenderer.invoke('config:get'),
  listGames: () => ipcRenderer.invoke('games:list'),
  launch: (id: string, join = false) => ipcRenderer.invoke('game:launch', id, join),
  install: (id: string) => ipcRenderer.invoke('game:install', id),
  localGames: () => ipcRenderer.invoke('games:local-settings'),
  downloadPallasite: () => ipcRenderer.invoke('game:download-pallasite'),
  linkWindowsGame: (id: string) => ipcRenderer.invoke('game:link-windows', id),
  back: () => ipcRenderer.invoke('game:back'),
  markReady: () => ipcRenderer.invoke('arcade:ready'),
  gamestrCatalogue: () => ipcRenderer.invoke('gamestr:catalogue'),
  gamestrImport: (slug: string) => ipcRenderer.invoke('gamestr:import', slug),
  onReturn: (cb: () => void) => {
    // F5 (admin rescan) re-runs the preload - removeAllListeners ensures only
    // one handler survives each reload (prevents stacking across hot-reloads).
    ipcRenderer.removeAllListeners('game:returned')
    ipcRenderer.on('game:returned', () => cb())
  },
  onWebReady: (cb: () => void) => {
    ipcRenderer.removeAllListeners('game:web-ready')
    ipcRenderer.on('game:web-ready', () => cb())
  },
  onError: (cb: (msg: string) => void) => {
    ipcRenderer.removeAllListeners('game:error')
    ipcRenderer.on('game:error', (_e, msg: string) => cb(msg))
  },
})
