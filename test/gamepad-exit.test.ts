/**
 * Unit tests for the native-game controller exit watcher (src/main/gamepad-exit.ts).
 *
 * Pure parsers (parseInputEvents, isCabinetExitPress, parseGamepadEventDevices) and the
 * GamepadExitWatcher with a fake stream - no real /dev/input, no Electron.
 *
 * What still needs the real booth (NOT covered here):
 *   - The session ACL on /dev/input/eventN actually granting the --user service read access.
 *   - Whether the Xbox controller's firmware reports BTN_MODE (Guide) over Bluetooth.
 *   - createReadStream on a char device delivering input_event records as they arrive.
 */

import { execFileSync } from 'node:child_process'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  parseInputEvents,
  isCabinetExitPress,
  parseGamepadEventDevices,
  GamepadExitWatcher,
  openEvdevStream,
  EV_KEY,
  BTN_SELECT,
  BTN_START,
  BTN_MODE,
  INPUT_EVENT_SIZE,
  type ReadableLike,
} from '../src/main/gamepad-exit'

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Build a 24-byte input_event record (x86_64 layout). */
function ev(type: number, code: number, value: number): Buffer {
  const b = Buffer.alloc(INPUT_EVENT_SIZE)
  b.writeUInt16LE(type, 16)
  b.writeUInt16LE(code, 18)
  b.writeInt32LE(value, 20)
  return b
}

/** A controllable fake of the readable-stream surface the watcher consumes. */
class FakeStream implements ReadableLike {
  private handlers: Record<string, (arg: never) => void> = {}
  destroyed = false
  on(event: 'data' | 'error', cb: (arg: never) => void): void {
    this.handlers[event] = cb
  }
  feed(chunk: Buffer): void {
    this.handlers['data']?.(chunk as never)
  }
  fail(err: Error): void {
    this.handlers['error']?.(err as never)
  }
  destroy(): void {
    this.destroyed = true
  }
}

// Captured from the booth (axenstax@192.168.191.32) - two Xbox controllers,
// plus a mouse block (no js handler) that must be excluded.
const PROC_FIXTURE = `
N: Name="ImPS/2 Logitech Wheel Mouse"
P: Phys=isa0060/serio2/input0
H: Handlers=mouse2 event11
B: EV=7

N: Name="Xbox Wireless Controller"
P: Phys=38:fc:98:ea:9b:19
H: Handlers=kbd event8 js0
B: EV=20001b

N: Name="Xbox Wireless Controller"
P: Phys=38:fc:98:ea:9b:19
H: Handlers=kbd event19 js1
B: EV=20001b
`.trim()

// ── parseInputEvents ────────────────────────────────────────────────────────────

describe('parseInputEvents', () => {
  it('decodes a single record', () => {
    expect(parseInputEvents(ev(EV_KEY, BTN_START, 1))).toEqual([{ type: EV_KEY, code: BTN_START, value: 1 }])
  })

  it('decodes multiple concatenated records', () => {
    const buf = Buffer.concat([ev(EV_KEY, BTN_SELECT, 1), ev(EV_KEY, BTN_SELECT, 0)])
    expect(parseInputEvents(buf)).toEqual([
      { type: EV_KEY, code: BTN_SELECT, value: 1 },
      { type: EV_KEY, code: BTN_SELECT, value: 0 },
    ])
  })

  it('ignores a trailing partial record', () => {
    const buf = Buffer.concat([ev(EV_KEY, BTN_MODE, 1), Buffer.alloc(10)])
    expect(parseInputEvents(buf)).toEqual([{ type: EV_KEY, code: BTN_MODE, value: 1 }])
  })

  it('returns nothing for an empty / sub-record buffer', () => {
    expect(parseInputEvents(Buffer.alloc(0))).toEqual([])
    expect(parseInputEvents(Buffer.alloc(INPUT_EVENT_SIZE - 1))).toEqual([])
  })

  it('decodes a negative value (e.g. axis) correctly', () => {
    const b = ev(0x03, 0, -1)
    expect(parseInputEvents(b)[0].value).toBe(-1)
  })
})

// ── isCabinetExitPress ──────────────────────────────────────────────────────────

describe('isCabinetExitPress', () => {
  it('accepts Guide on its own', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: BTN_MODE, value: 1 })).toBe(true)
  })

  it.each([BTN_SELECT, BTN_START])('does not steal a lone View/Start press (%d)', code => {
    expect(isCabinetExitPress({ type: EV_KEY, code, value: 1 })).toBe(false)
  })

  it('accepts Start when View is already held', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: BTN_START, value: 1 }, new Set([BTN_SELECT]))).toBe(true)
  })

  it('accepts View when Start is already held', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: BTN_SELECT, value: 1 }, new Set([BTN_START]))).toBe(true)
  })

  it('release (value 0) → false', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: BTN_MODE, value: 0 })).toBe(false)
  })

  it('autorepeat (value 2) → false', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: BTN_MODE, value: 2 })).toBe(false)
  })

  it('a non-menu button (BTN_A = 304) press → false', () => {
    expect(isCabinetExitPress({ type: EV_KEY, code: 304, value: 1 })).toBe(false)
  })

  it('a non-EV_KEY event (EV_SYN) → false', () => {
    expect(isCabinetExitPress({ type: 0x00, code: BTN_MODE, value: 1 })).toBe(false)
  })
})

// ── parseGamepadEventDevices ─────────────────────────────────────────────────────

describe('parseGamepadEventDevices', () => {
  it('returns event devices only for blocks with a js handler', () => {
    expect(parseGamepadEventDevices(PROC_FIXTURE)).toEqual(['event8', 'event19'])
  })

  it('excludes the mouse block (no js handler)', () => {
    expect(parseGamepadEventDevices(PROC_FIXTURE)).not.toContain('event11')
  })

  it('returns [] for empty input', () => {
    expect(parseGamepadEventDevices('')).toEqual([])
  })

  it('skips a gamepad block that has js but no event handler', () => {
    const proc = 'N: Name="Odd Pad"\nH: Handlers=js0\nB: EV=20001b'
    expect(parseGamepadEventDevices(proc)).toEqual([])
  })
})

// ── GamepadExitWatcher ───────────────────────────────────────────────────────────

describe('GamepadExitWatcher', () => {
  function makeWatcher(stream: FakeStream) {
    let fired = 0
    const logs: string[] = []
    const w = new GamepadExitWatcher({
      listDevices: async () => ['/dev/input/event8'],
      openStream: () => stream,
      onMenuPress: () => { fired++ },
      log: m => { logs.push(m) },
    })
    return { w, fired: () => fired, logs }
  }

  it('fires onMenuPress on a Guide press', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    stream.feed(ev(EV_KEY, BTN_MODE, 1))
    expect(fired()).toBe(1)
  })

  it('leaves Start and View alone but fires when they form a chord', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    stream.feed(ev(EV_KEY, BTN_START, 1))
    expect(fired()).toBe(0)
    stream.feed(ev(EV_KEY, BTN_SELECT, 1))
    expect(fired()).toBe(1)
  })

  it('does not form an exit chord across two controller streams', async () => {
    let fired = 0
    const first = new FakeStream()
    const second = new FakeStream()
    const streams = [first, second]
    const w = new GamepadExitWatcher({
      listDevices: async () => ['/dev/input/event8', '/dev/input/event19'],
      openStream: () => streams.shift()!,
      onMenuPress: () => { fired++ },
    })
    await w.start()
    first.feed(ev(EV_KEY, BTN_SELECT, 1))
    second.feed(ev(EV_KEY, BTN_START, 1))
    expect(fired).toBe(0)
  })

  it('does not fire on a non-menu button', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    stream.feed(ev(EV_KEY, 304 /* BTN_A */, 1))
    expect(fired()).toBe(0)
  })

  it('reassembles a record split across two chunks', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    const record = ev(EV_KEY, BTN_MODE, 1)
    stream.feed(record.subarray(0, 10))
    expect(fired()).toBe(0)          // partial - nothing yet
    stream.feed(record.subarray(10)) // completes the record
    expect(fired()).toBe(1)
  })

  it('fires once per press across a press/release pair', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    stream.feed(Buffer.concat([ev(EV_KEY, BTN_MODE, 1), ev(EV_KEY, BTN_MODE, 0)]))
    expect(fired()).toBe(1)
  })

  it('stop() destroys the stream and ignores further data', async () => {
    const stream = new FakeStream()
    const { w, fired } = makeWatcher(stream)
    await w.start()
    w.stop()
    expect(stream.destroyed).toBe(true)
    stream.feed(ev(EV_KEY, BTN_MODE, 1))
    expect(fired()).toBe(0)
  })

  it('start() is idempotent (second call opens nothing new)', async () => {
    let opens = 0
    const stream = new FakeStream()
    const w = new GamepadExitWatcher({
      listDevices: async () => ['/dev/input/event8'],
      openStream: () => { opens++; return stream },
      onMenuPress: () => {},
    })
    await w.start()
    await w.start()
    expect(opens).toBe(1)
  })

  it('survives listDevices rejection (logs, opens nothing)', async () => {
    let fired = 0
    const w = new GamepadExitWatcher({
      listDevices: async () => { throw new Error('no /proc on macOS') },
      openStream: () => { throw new Error('should not be called') },
      onMenuPress: () => { fired++ },
    })
    await expect(w.start()).resolves.toBeUndefined()
    expect(fired).toBe(0)
  })
})

describe.skipIf(process.platform === 'win32')('reading a controller', () => {
  // A waiting read once held a worker thread until the next button press. That stopped
  // the arcade quitting, and four quiet controllers stopped all its file access.
  it('leaves file access free while controllers are quiet, and still sees presses', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pads-'))
    const paths = ['a', 'b', 'c', 'd', 'e'].map(name => join(dir, name))
    execFileSync('mkfifo', paths)
    const pads = await Promise.all(paths.map(path => open(path, 'r+')))
    const seen: Buffer[] = []
    const streams = paths.map(path => openEvdevStream(path))
    try {
      streams[4].on('data', chunk => seen.push(chunk))
      await new Promise(resolve => setTimeout(resolve, 100))
      const file = await Promise.race([
        readFile('package.json', 'utf8'),
        new Promise<string>(resolve => setTimeout(() => resolve('blocked'), 1000)),
      ])
      expect(file).toContain('gamestr-arcade')
      await pads[4].write(ev(EV_KEY, BTN_MODE, 1))
      await expect.poll(() => seen.length).toBe(1)
      expect(parseInputEvents(seen[0])).toEqual([{ type: EV_KEY, code: BTN_MODE, value: 1 }])
      // A fast controller sends more than one read holds. All of it arrives without a pause between reads.
      seen.length = 0
      const burst = 64 * 20
      const started = performance.now()
      await pads[4].write(Buffer.concat(Array.from({ length: burst }, () => ev(EV_KEY, BTN_START, 1))))
      await expect.poll(() => Buffer.concat(seen).length, { interval: 5 }).toBe(burst * INPUT_EVENT_SIZE)
      expect(performance.now() - started).toBeLessThan(300)
    } finally {
      streams.forEach(stream => stream.destroy())
      // Free any read still waiting, so a failure ends instead of hanging the test run.
      for (const pad of pads) { pad.write(Buffer.alloc(INPUT_EVENT_SIZE)).catch(() => {}) }
      await new Promise(resolve => setTimeout(resolve, 100))
      await Promise.all(pads.map(pad => pad.close()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})
