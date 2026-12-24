// Where the song is and what moves it: play, stop, the head, the tempo, the bars and the loop. There is one for the
// page, as there is one clock on the audio thread (KD-27). It knows no screen (KD-23): a flow of the user may show it one day.
import type { Audio } from '../host/host.ts';
import type { Project } from '../project/project.ts';
import type { Loop, Timing } from '../project/song-file.ts';
import { REST, SongFile, TEMPO } from '../project/song-file.ts';

/** The least that a loop can be long: a sixteenth. */
const LEAST = 0.25;

export class Transport {
  playing = false;
  #audio: Audio;
  #file: SongFile | undefined;
  #timing: Timing = REST;
  #beat = 0;
  /** How many times the clock was told something. */
  #told = 0;
  #heard = new Set<() => void>();

  constructor(audio: Audio) {
    this.#audio = audio;
    // An older word says where it was before the last thing that it was told.
    audio.follow(({ beat, told }) => { if (told >= this.#told) this.#beat = beat; });
  }

  /** Quarter notes from the head of the song. It moves without a word to those who listen. */
  get beat(): number { return this.#beat; }
  get tempo(): number { return this.#timing.tempo; }
  get meter(): readonly [number, number] { return this.#timing.meter; }
  get loop(): Loop { return this.#timing.loop; }
  /** Quarter notes in a bar. */
  get bar(): number { return 4 * this.meter[0] / this.meter[1]; }
  /** Why the file of the song cannot be read. */
  get trouble(): string | undefined { return this.#file?.trouble; }

  /** Hears every change but the place. */
  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** Another project: it stands at the head of its song. */
  open(project: Project): void {
    const file: SongFile = new SongFile(project, () => {
      if (this.#file === file) this.#take(file.timing);
    });
    this.#file = file;
    this.playing = false;
    this.#beat = 0;
    this.#conduct({ playing: false, beat: 0 });
    this.#take(file.timing);
  }

  /** Call it from a click: the page may sound only after one. */
  async play(): Promise<void> {
    await this.#audio.start();
    if (this.playing) return;
    this.playing = true;
    this.#conduct({ playing: true });
    this.#say();
  }

  /** It stays where it is, and goes on from there. */
  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    this.#conduct({ playing: false });
    this.#say();
  }

  seek(beat: number): void {
    this.#beat = Math.max(0, beat);
    this.#conduct({ beat: this.#beat });
    this.#say();
  }

  setTempo(tempo: number): void {
    if (Number.isFinite(tempo)) this.#keep({ tempo: Math.min(TEMPO.max, Math.max(TEMPO.min, tempo)) });
  }

  setMeter(count: number, unit: number): void {
    if (Number.isInteger(count)) this.#keep({ meter: [Math.min(32, Math.max(1, count)), unit] });
  }

  setLoop(loop: Partial<Loop>): void {
    const next = { ...this.loop, ...loop };
    if (!Number.isFinite(next.from) || !Number.isFinite(next.to)) return;
    const from = Math.max(0, next.from);
    this.#keep({ loop: { from, to: Math.max(from + LEAST, next.to), on: next.on } });
  }

  #keep(change: Partial<Timing>): void {
    const timing = { ...this.#timing, ...change };
    this.#file?.write(timing);
    this.#take(timing);
  }

  #take(timing: Timing): void {
    this.#timing = timing;
    const { tempo, meter, loop } = timing;
    this.#conduct({ tempo, meter, loop: loop.on ? [loop.from, loop.to] : null });
    this.#say();
  }

  #conduct(course: Parameters<Audio['conduct']>[0]): void {
    this.#told++;
    this.#audio.conduct(course);
  }

  #say(): void {
    for (const heard of [...this.#heard]) heard();
  }
}

/** `3.2.1`: the bar, the beat in it and the sixteenth in that, all from one. */
export function placeOf(beat: number, [count, unit]: readonly [number, number]): string {
  // The clock may stand a hair before a line.
  const at = beat + 1e-6;
  const [bar, one] = [4 * count / unit, 4 / unit];
  const inBar = at % bar;
  return [Math.floor(at / bar), Math.floor(inBar / one), Math.floor(inBar % one / 0.25)].map((n) => n + 1).join('.');
}
