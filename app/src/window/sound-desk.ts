// Which device sounds, which one is heard, and what to do when one is gone (KT-47). There is one for the page. It
// knows no screen (KD-23). The devices are of this person at this machine, so they are kept in the browser and not in
// the project; whether something comes in is kept nowhere: a hand opens it each time, because it can howl.
import type { Audio, Device, Inlet, Output } from '../host/host.ts';

/** A place in the browser for one text. */
export interface Drawer {
  read(): string | null | undefined;
  write(text: string): void;
}

interface Kept {
  outlet?: Device;
  inlet?: Device;
  /** By the name of the device: the outlets of the left and the right, from 0. */
  sides: Record<string, [number, number]>;
}

/** The device of the system has no name of its own in `sides`. */
const USUAL = '';

export class SoundDesk {
  inlets: readonly Device[] = [];
  outlets: readonly Device[] = [];
  /** The browser tells the devices only after the permission. Later there may be none left. */
  known = false;
  /** What comes in, while it is open. */
  inlet: Inlet | undefined;
  /** Seconds from a flow out and back into a flow, as measured with these devices. `lost`: the clicks did not come back. */
  way: number | 'lost' | undefined;
  measuring = false;
  /** It is on its way: the browser may be asking the user. */
  opening = false;
  /** Of the device that sounds. `undefined` before anything has sounded. */
  output: Output | undefined;
  #audio: Audio;
  #drawer: Drawer;
  #kept: Kept;
  /** Of the outlet, and of what comes in. */
  #news: { out?: string; in?: string } = {};
  /** What the system had as its own the last time. */
  #usual = '';
  /** The chosen device is not there, and another one sounds in its place. */
  #lost = false;
  /** What was asked for last. */
  #leads: string | undefined;
  #heard = new Set<() => void>();
  #turn: Promise<void> = Promise.resolve();

  constructor(audio: Audio, drawer: Drawer) {
    this.#audio = audio;
    this.#drawer = drawer;
    this.#kept = readKept(drawer.read());
    audio.changed(() => void this.look());
  }

  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** The devices that the user chose, also while they are not there. `undefined`: those of the system. */
  get outlet(): Device | undefined { return this.#kept.outlet; }
  get entrance(): Device | undefined { return this.#kept.inlet; }
  /** What did not work, or what was done because a device came or went. */
  get news(): string | undefined { return [this.#news.out, this.#news.in].filter(Boolean).join('。') || undefined; }
  get lost(): boolean { return this.#lost; }
  get sides(): readonly [number, number] { return this.#kept.sides[this.#lost ? USUAL : this.#kept.outlet?.name ?? USUAL] ?? [0, 1]; }
  /** The largest sample of late on each channel that comes in. */
  get incoming(): readonly number[] { return this.#audio.incoming(); }

  /** The user has read it. */
  dismiss(): void {
    this.#news = {};
    this.#tell();
  }

  /** What is there now, and what follows from it. One look after the other. */
  look(): Promise<void> {
    return this.#turn = this.#turn.then(() => this.#look()).catch((e: unknown) => this.#say({ out: words(e) }));
  }

  async #look(): Promise<void> {
    const { inlets, outlets, usual } = await this.#audio.devices();
    this.inlets = inlets;
    this.outlets = outlets;
    this.known ||= inlets.length + outlets.length > 0;
    const { outlet } = this.#kept;
    const there = outlet && this.#find(outlets, outlet);
    const was = this.#lost;
    this.#lost = outlet !== undefined && !there;
    // The same device can have another id, after the user has cleared what the browser keeps.
    if (there && there.id !== outlet!.id) this.#keep({ outlet: there });
    if (there?.id !== this.#leads) await this.#lead(there?.id);
    const gone = outlet && this.#lost && !was && this.known;
    // What came in went to headphones, and would go to a speaker beside the microphone now.
    const shut = this.inlet !== undefined && (gone || (outlet === undefined || this.#lost) && this.#usual !== '' && usual !== this.#usual);
    if (shut) this.close();
    this.#usual = usual;
    if (gone) this.#news.out = `出口の「${outlet.name}」がつながっていないので、パソコンの既定の出口で鳴らします`;
    else if (outlet && was && !this.#lost) this.#news.out = `出口の「${outlet.name}」がつながりました`;
    if (shut) this.#news.in = '出口が替わったので、ハウリングを防ぐために入力を切りました';
    this.#tell();
  }

  #find(all: readonly Device[], { id, name }: Device): Device | undefined {
    return all.find((d) => d.id === id) ?? all.find((d) => d.name === name);
  }

  async #lead(id: string | undefined): Promise<void> {
    await this.#audio.setOutlet(id);
    this.#leads = id;
    this.way = undefined;
    this.#audio.setSides(...this.sides);
    if (this.output) this.output = await this.#audio.start();
  }

  /** Asks the browser for the names. Call it from a click. */
  async permit(): Promise<void> {
    this.#news = {};
    try {
      await this.#audio.permit();
    } catch (e) {
      return this.#say({ in: refused(e) });
    }
    await this.look();
  }

  /** Call it from a click: how many outlets there are is known only when it is ready to sound. */
  async ready(): Promise<void> {
    this.output = await this.#audio.start();
    this.#tell();
  }

  async chooseOutlet(device: Device | undefined): Promise<void> {
    this.#news = {};
    const before = this.#kept.outlet;
    const lost = this.#lost;
    this.#keep({ outlet: device });
    this.#lost = false;
    try {
      await this.#lead(device?.id);
    } catch (e) {
      this.#keep({ outlet: before });
      this.#lost = lost;
      this.#news.out = `「${device?.name ?? '既定'}」で鳴らせません: ${words(e)}`;
    }
    this.#tell();
  }

  setSides(left: number, right: number): void {
    this.#keep({ sides: { ...this.#kept.sides, [this.#kept.outlet?.name ?? USUAL]: [left, right] } });
    this.#audio.setSides(left, right);
    this.#tell();
  }

  /** Another one is opened by hand again. */
  chooseInlet(device: Device | undefined): void {
    this.#news = {};
    this.close();
    this.way = undefined;
    this.#keep({ inlet: device });
    this.#tell();
  }

  /** What comes in is heard by the flows from now on. Call it from a click. */
  async open(): Promise<void> {
    if (this.opening || this.inlet) return;
    this.#news = {};
    this.opening = true;
    this.#tell();
    const { inlet: wanted } = this.#kept;
    try {
      const found = wanted && this.known ? this.#find(this.inlets, wanted) : wanted;
      if (wanted && !found) throw new Error(`入口の「${wanted.name}」がつながっていません`);
      const inlet = await this.#audio.openInlet(found?.id, () => {
        this.inlet = undefined;
        this.#say({ in: `入口の「${wanted?.name ?? '既定の機器'}」が外れたので、入力を切りました。挿し直したら、もう一度入れてください` });
      });
      // Shut again while the browser was asking.
      if (!this.opening) return this.#audio.closeInlet();
      this.inlet = inlet;
      if (inlet.touched.length > 0) this.#news.in = `ブラウザが入力の音に手を入れています（${inlet.touched.join('、')}）。楽器の音が変わることがあります`;
      this.output = await this.#audio.start();
    } catch (e) {
      this.#news.in = refused(e);
    } finally {
      this.opening = false;
    }
    // With the permission the devices have their names.
    await this.look();
  }

  close(): void {
    this.opening = false;
    this.inlet = undefined;
    this.#audio.closeInlet();
    this.#tell();
  }

  /** Clicks a few times. Call it while something comes in. */
  async measure(): Promise<void> {
    if (!this.inlet || this.measuring) return;
    this.measuring = true;
    this.#tell();
    const { inlet } = this;
    try {
      const way = await this.#audio.measure();
      // Shut, or another device, while it was measured.
      if (this.inlet === inlet) this.way = way ?? 'lost';
    } catch (e) {
      this.#news.in = words(e);
    } finally {
      this.measuring = false;
      this.#tell();
    }
  }

  #keep(change: Partial<Kept>): void {
    this.#kept = { ...this.#kept, ...change };
    this.#drawer.write(JSON.stringify(this.#kept));
  }

  #say(news: { out?: string; in?: string }): void {
    this.#news = { ...this.#news, ...news };
    this.#tell();
  }

  #tell(): void {
    for (const heard of [...this.#heard]) heard();
  }
}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function refused(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError') return 'マイクの許可が無いので、入力と、機器の名前は使えません。出口は既定のまま鳴ります。使うには、アドレス欄の左の印からマイクを許可してください';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return '入口の機器が見つかりません';
  return words(e);
}

function readKept(text: string | null | undefined): Kept {
  try {
    const kept = JSON.parse(text ?? '') as Partial<Kept> | null;
    return { ...kept, sides: kept?.sides ?? {} };
  } catch {
    return { sides: {} };
  }
}
