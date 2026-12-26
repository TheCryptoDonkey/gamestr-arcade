import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PHONE_IDLE_MS, PHONE_REFRESH_MS, PHONE_STICK_STALE_MS, PhonePipe, phoneFrame } from '../src/main/phone-pipe'
import { neutralPhone, type PhoneSnapshot } from '../src/shared/phone-input'

const RELEASED = [0, 0, 0, 0, 0, 0]

function phone(axes = [0, 0, 0, 0], pressed: number[] = []): PhoneSnapshot {
  return { connected: true, axes, buttons: Array.from({ length: 17 }, (_, index) => pressed.includes(index)) }
}

describe('phoneFrame', () => {
  it('matches the byte layout the game reads', () => {
    expect([...phoneFrame(phone([1, -1, 0.5, -0.5], [0, 5, 7]))]).toEqual([127, 129, 64, 193, 0b10100001, 1])
    expect([...phoneFrame(phone([0, 0, 0, 0], [8, 9, 16]))]).toEqual([0, 0, 0, 0, 0, 1])
    expect([...phoneFrame(neutralPhone())]).toEqual(RELEASED)
  })

  it.each([
    ['up', [12], 2], ['down', [13], 4], ['left', [14], 8], ['right', [15], 16], ['up and right with A', [12, 15, 0], 19],
  ])('sends d-pad %s where the game reads it', (_name, pressed, bits) => {
    expect([...phoneFrame(phone([0, 0, 0, 0], pressed))]).toEqual([0, 0, 0, 0, bits, 1])
  })
})

describe('PhonePipe', () => {
  let frames: number[][]
  let output: Writable
  let pipe: PhonePipe

  beforeEach(() => {
    vi.useFakeTimers()
    frames = []
    output = new Writable({ write(chunk, _encoding, done) { frames.push([...chunk]); done() } })
    pipe = new PhonePipe(output)
  })
  afterEach(() => {
    pipe.close()
    vi.useRealTimers()
  })

  it('leaves the cabinet controller in charge until the phone is used', () => {
    pipe.update(phone())
    vi.advanceTimersByTime(5000)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every(frame => frame.join() === RELEASED.join())).toBe(true)
    pipe.update(phone([0, 0, 0, 0], [5]))
    expect(frames.at(-1)).toEqual([0, 0, 0, 0, 32, 1])
    pipe.update(phone())
    expect(frames.at(-1)).toEqual([0, 0, 0, 0, 0, 1])
  })

  it('keeps sending a held control inside the time the game allows', () => {
    pipe.update(phone([0, 0, 0, 0], [0]))
    frames.length = 0
    vi.advanceTimersByTime(3000)
    expect(PHONE_REFRESH_MS * 3).toBeLessThan(350)
    expect(frames).toHaveLength(3000 / PHONE_REFRESH_MS)
    expect(frames.every(frame => frame[4] === 1 && frame[5] === 1)).toBe(true)
  })

  it('centres a stick when its phone goes silent, but not while it repeats', () => {
    for (let elapsed = 0; elapsed < 3000; elapsed += 250) {
      pipe.update(phone([1, 0, 0, 0]))
      vi.advanceTimersByTime(250)
      expect(frames.at(-1)).toEqual([127, 0, 0, 0, 0, 1])
    }
    vi.advanceTimersByTime(PHONE_STICK_STALE_MS)
    expect(frames.at(-1)).toEqual([0, 0, 0, 0, 0, 1])
  })

  it('returns control to the cabinet when the phone is unused or lost', () => {
    pipe.update(phone([0, 0, 0, 0], [0]))
    pipe.update(phone())
    vi.advanceTimersByTime(PHONE_IDLE_MS - 200)
    expect(frames.at(-1)![5]).toBe(1)
    vi.advanceTimersByTime(400)
    expect(frames.at(-1)).toEqual(RELEASED)

    pipe.update(phone([0, 0, 0, 0], [0]))
    expect(frames.at(-1)).toEqual([0, 0, 0, 0, 1, 1])
    pipe.update(neutralPhone())
    expect(frames.at(-1)).toEqual(RELEASED)
    pipe.update(phone())
    vi.advanceTimersByTime(100)
    expect(frames.at(-1)).toEqual(RELEASED)
  })

  it('does not queue old frames for a game that stops reading', () => {
    pipe.close()
    let release: (() => void) | undefined
    const stalled = new Writable({ write(_chunk, _encoding, done) { release = done } })
    pipe = new PhonePipe(stalled)
    pipe.update(phone([0, 0, 0, 0], [0]))
    vi.advanceTimersByTime(60_000)
    expect(stalled.writableLength).toBeLessThanOrEqual(384)
    release!()
  })

  it('stops quietly when the game closes its input', async () => {
    output.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    await new Promise<void>(resolve => process.nextTick(resolve)) // the stream reports the error on a later tick
    vi.advanceTimersByTime(1000)
    pipe.update(phone([1, 0, 0, 0]))
    expect(frames).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
