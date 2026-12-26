import type { Writable } from 'node:stream'
import { DPAD } from '../shared/gamepad'
import { neutralPhone, type PhoneSnapshot } from '../shared/phone-input'

/** Tells the game that its standard input carries phone frames. */
export const PHONE_PIPE_ENV = { JOYSTICK_PIPE: '1' }
/** The game releases every control after 350 ms without a frame. */
export const PHONE_REFRESH_MS = 75
/** The phone repeats a held stick every 50 ms, so a silent stick has lost its phone. */
export const PHONE_STICK_STALE_MS = 750
/** An unused phone gives the cabinet controller back after this long. */
export const PHONE_IDLE_MS = 10_000
/** A game that stops reading must not build up a queue of old frames. */
const MAX_QUEUED_BYTES = 384

const RELEASED = Buffer.alloc(6)

/**
 * Four signed axes (left X/Y, right X/Y), the A B X Y L1 R1 L2 R2 bits, then 1 while the phone has control.
 * Up, down, left and right use the B, X, Y and L1 bits, so a game reads one set or the other.
 */
export function phoneFrame(snapshot: PhoneSnapshot): Buffer {
  const frame = Buffer.alloc(6)
  if (!snapshot.connected) return frame
  snapshot.axes.forEach((value, index) => frame.writeInt8(Math.round(value * 127), index))
  const held = [...snapshot.buttons.slice(0, 8)]
  snapshot.buttons.slice(DPAD.UP, DPAD.RIGHT + 1).forEach((pressed, index) => { held[index + 1] ||= pressed })
  frame[4] = held.reduce((mask, pressed, bit) => mask | (pressed ? 1 << bit : 0), 0)
  frame[5] = 1
  return frame
}

/**
 * Sends the paired phone's controls to a native game.
 *
 * The game ignores the cabinet controller while a phone has control, so the
 * phone takes control when it is first used in a session, not when it is paired.
 */
export class PhonePipe {
  private snapshot = neutralPhone()
  private receivedAt = 0
  private usedAt: number | null = null
  private last: Buffer = RELEASED
  private readonly timer: ReturnType<typeof setInterval>

  constructor(private readonly output: Writable) {
    // The game can exit between frames. Its exit is reported by the launcher.
    output.on('error', () => this.close())
    this.timer = setInterval(() => this.write(this.frame()), PHONE_REFRESH_MS)
  }

  update(snapshot: PhoneSnapshot): void {
    this.snapshot = snapshot
    this.receivedAt = performance.now()
    const frame = this.frame()
    if (!frame.equals(this.last)) this.write(frame)
  }

  close(): void {
    clearInterval(this.timer)
    this.output.destroy()
  }

  private frame(): Buffer {
    const now = performance.now()
    const stale = now - this.receivedAt > PHONE_STICK_STALE_MS
    const frame = phoneFrame(stale ? { ...this.snapshot, axes: [0, 0, 0, 0] } : this.snapshot)
    if (!frame[5]) this.usedAt = null
    else if (frame.subarray(0, 5).some(Boolean)) this.usedAt = now
    const inControl = this.usedAt !== null && now - this.usedAt <= PHONE_IDLE_MS
    return inControl ? frame : RELEASED
  }

  private write(frame: Buffer): void {
    if (!this.output.writable || this.output.writableLength >= MAX_QUEUED_BYTES) return
    this.last = frame
    this.output.write(frame)
  }
}
