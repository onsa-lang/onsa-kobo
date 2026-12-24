// When what a hand plays on a device is heard (KT-48). A key comes with the time at which it was struck, on the clock
// of the page, and reaches the audio thread a little later, now more and now less. If each were played as it comes, the
// rhythm would shake by that much. So all of them wait until the same time after their stroke. Knows no browser.

/** Strokes that say how long the way is now. */
const LAST = 32;
/** Milliseconds that one waits at most for the slowest: a way that was far longer is an accident, and not the way. */
const ROOM = 8;

export class Steady {
  #ways: number[] = [];
  #room: number;
  #last = 0;

  constructor(sampleRate: number) {
    this.#room = ROOM * sampleRate / 1000;
  }

  /**
   * The frame for what was struck at the frame `at`, when `now` is the first frame that can still be played. Without
   * `at` that is now. Nothing goes before what came before it.
   */
  place(at: number | undefined, now: number): number {
    let frame = now;
    if (at !== undefined) {
      this.#ways.push(now - at);
      if (this.#ways.length > LAST) this.#ways.shift();
      const wait = Math.min(Math.max(...this.#ways), Math.min(...this.#ways) + this.#room);
      frame = Math.max(now, Math.round(at + wait));
    }
    return this.#last = Math.max(frame, this.#last);
  }
}

/** Looks at the two clocks that say how far they are apart now. */
const LOOKS = 16;
/** Seconds of a jump: the sound rested, or goes out elsewhere. */
const JUMP = 0.02;

/** Brings the clock of the page (milliseconds) and that of the sound (seconds) together. Each look at them is a little wrong. */
export class Meeting {
  #apart: number[] = [];

  /** The two clocks at one moment. */
  look(sound: number, page: number): void {
    const apart = sound - page / 1000;
    if (this.#apart.length > 0 && Math.abs(apart - this.#middle) > JUMP) this.#apart = [];
    this.#apart.push(apart);
    if (this.#apart.length > LOOKS) this.#apart.shift();
  }

  get #middle(): number {
    const sorted = [...this.#apart].sort((a, b) => a - b);
    return sorted[sorted.length >> 1]!;
  }

  /** Seconds on the clock of the sound. `undefined` before the first look. */
  at(page: number): number | undefined {
    return this.#apart.length > 0 ? page / 1000 + this.#middle : undefined;
  }
}
