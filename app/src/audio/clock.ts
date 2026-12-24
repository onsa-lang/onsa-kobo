// The one time that all flows on the audio thread go by (KD-27): where the song is, how fast it goes, and the loop.
// Knows nothing of the flows and nothing of the browser. `advance` allocates nothing once it has run.

/** What is told to the clock. What is left out stays as it is. */
export interface Course {
  playing?: boolean;
  /** Where to go, in quarter notes from the head of the song. */
  beat?: number;
  /** Quarter notes in a minute. */
  tempo?: number;
  /** `[3, 4]`: three quarters. */
  meter?: readonly [number, number];
  /** From and to. `null`: it goes on. */
  loop?: readonly [number, number] | null;
}

/** Where it is, as the audio thread says it. */
export interface Moment {
  beat: number;
  playing: boolean;
  /** How many times it had been told something. What is older than the last one says where it was before that. */
  told: number;
}

/** A piece of a block through which the time runs evenly. */
export interface Span {
  from: number;
  frames: number;
  /** At its first frame. */
  beat: number;
  /** Where the bar of that beat begins. */
  bar: number;
  /** The time does not go on from the span before: someone went elsewhere, or the loop went back. */
  jump: boolean;
  /** The place from which it is counted, and the frames since then. */
  head: number;
  run: number;
}

/** A part of a frame that is forgiven: the place of a frame is a rounded number. */
const NEAR = 1e-3;

export class Clock {
  playing = false;
  tempo = 120;
  meter: readonly [number, number] = [4, 4];
  told = 0;
  readonly spans: Span[] = [];
  /** How many of `spans` are of the block of now. */
  count = 0;
  #loop: readonly [number, number] | null = null;
  #rate: number;
  /** The place is always counted from the last one that was given, so that it is the same however the frames are cut into blocks. */
  #from = 0;
  #run = 0;
  #jumped = false;

  constructor(sampleRate: number) {
    this.#rate = sampleRate;
  }

  get beat(): number { return this.#from + this.#run * this.#step; }
  get #step(): number { return this.tempo / (60 * this.#rate); }

  tell({ playing, beat, tempo, meter, loop }: Course): void {
    this.told++;
    this.#from = beat ?? this.beat;
    this.#run = 0;
    if (beat !== undefined) this.#jumped = true;
    if (playing !== undefined) this.playing = playing;
    if (tempo !== undefined) this.tempo = tempo;
    if (meter !== undefined) this.meter = meter;
    if (loop !== undefined) this.#loop = loop;
  }

  /** Cuts the next block where the loop goes back and where a bar begins, and goes on to the block after it. */
  advance(frames: number): void {
    this.count = 0;
    for (let from = 0; from < frames;) {
      const end = this.playing ? this.#end() : Infinity;
      const bar = this.#bar();
      const rest = this.playing ? Math.min(frames - from, Math.min(end, this.#until(bar + this.#long)) - this.#run) : frames - from;
      this.#put(from, rest, bar);
      from += rest;
      if (!this.playing) continue;
      this.#run += rest;
      if (this.#run < end) continue;
      const [first, last] = this.#loop!;
      const over = this.beat - last;
      this.#from = first + (over > NEAR * this.#step ? over : 0);
      this.#run = 0;
      this.#jumped = true;
    }
  }

  /**
   * The first frame at or after a beat, counted from the head of a span of this block. It is before the span when it is
   * negative, and the same frame of the sound for every way to cut the blocks.
   */
  frameIn({ head, run }: Span, beat: number): number {
    return Math.ceil((beat - head) / this.#step - NEAR) - run;
  }

  /** Where the song is at a frame of a span of this block, while it plays. */
  beatIn({ head, run }: Span, frame: number): number {
    return head + (run + frame) * this.#step;
  }

  /** Frames from the last place that was given to the first one at or after the end of the loop. */
  #end(): number {
    if (!this.#loop) return Infinity;
    const [first, last] = this.#loop;
    // Behind the loop it goes on, and one of no length is none.
    if (this.#from >= last - NEAR * this.#step || last - first < 2 * this.#step) return Infinity;
    return Math.max(1, this.#until(last));
  }

  #until(beat: number): number {
    return Math.ceil((beat - this.#from) / this.#step - NEAR);
  }

  /** Quarter notes in a bar. */
  get #long(): number { return 4 * this.meter[0] / this.meter[1]; }

  #bar(): number {
    return Math.floor((this.beat + 2 * NEAR * this.#step) / this.#long) * this.#long;
  }

  #put(from: number, frames: number, bar: number): void {
    const span = this.spans[this.count++] ?? (this.spans[this.count - 1] = { from: 0, frames: 0, beat: 0, bar: 0, jump: false, head: 0, run: 0 });
    span.from = from;
    span.frames = frames;
    span.beat = this.beat;
    span.bar = bar;
    span.jump = this.#jumped;
    span.head = this.#from;
    span.run = this.#run;
    this.#jumped = false;
  }
}
