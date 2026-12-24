// The page's side of the port (host.ts). Nothing else in the app touches these browser APIs.
import type { Course, Moment } from '../audio/clock.ts';
import type { FromVoice, VoicePort } from '../audio/voice.ts';
import { openVoice } from '../audio/voice.ts';
import { Meeting } from '../audio/steady.ts';
import { Echo, middle } from '../audio/way.ts';
import type { Audio, Devices, Files, Folder, Host, Inlet, LastFolder, Midi, MidiEars, Output, Playing, Sound, Stamp } from './host.ts';
import { isProjectFile, skipsDirectory } from './paths.ts';
import { recall, remember } from './remember.ts';

/** `ear` makes a node that hears the voices before the volume: the check of the page listens there. */
export function browserHost(ear?: (context: AudioContext) => AudioNode): Host {
  return { files: new PageFiles(), audio: new PageAudio(ear), midi: new PageMidi() };
}

// ---- files: the folder on the disk itself, which only Chrome and Edge give (KD-5) ----

type Permission = { queryPermission(o: object): Promise<string>; requestPermission(o: object): Promise<string> };
type Picker = (options: object) => Promise<FileSystemDirectoryHandle>;
const WRITE = { mode: 'readwrite' };
const LAST = 'last-folder';

class PageFiles implements Files {
  async pick(): Promise<Folder | undefined> {
    const picker = (globalThis as { showDirectoryPicker?: Picker }).showDirectoryPicker;
    if (!picker) throw new Error('このブラウザは手元のフォルダを開けません。Chrome で開いてください');
    let handle;
    try {
      handle = await picker({ id: 'onsa-kobo', ...WRITE });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return undefined;
      throw e;
    }
    // The folder opens even when the browser cannot remember it.
    await remember(LAST, handle).catch(() => {});
    return new PageFolder(handle);
  }

  async last(): Promise<LastFolder | undefined> {
    const handle = await recall<FileSystemDirectoryHandle & Permission>(LAST).catch(() => undefined);
    return handle && {
      name: handle.name,
      async open() {
        const granted = await handle.queryPermission(WRITE) === 'granted' || await handle.requestPermission(WRITE) === 'granted';
        return granted ? new PageFolder(handle) : undefined;
      },
    };
  }
}

export class PageFolder implements Folder {
  readonly name: string;
  #root: FileSystemDirectoryHandle;

  constructor(root: FileSystemDirectoryHandle) {
    this.name = root.name;
    this.#root = root;
  }

  async list(): Promise<Map<string, Stamp>> {
    const found = new Map<string, Stamp>();
    const walk = async (directory: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const entry of directory.values()) {
        const path = prefix + entry.name;
        if (entry.kind === 'directory') {
          if (!skipsDirectory(path)) await walk(entry as FileSystemDirectoryHandle, `${path}/`);
        } else if (isProjectFile(path)) {
          found.set(path, stamp(await (entry as FileSystemFileHandle).getFile()));
        }
      }
    };
    await walk(this.#root, '');
    return found;
  }

  async read(path: string): Promise<{ text: string; stamp: Stamp }> {
    const file = await (await this.#file(path)).getFile();
    return { text: await file.text(), stamp: stamp(file) };
  }

  async write(path: string, content: string | Uint8Array<ArrayBuffer>): Promise<Stamp> {
    const handle = await this.#file(path, true);
    // Chrome writes beside the file and puts it in place at `close`, so a failure leaves the old text.
    const out = await handle.createWritable();
    try {
      await out.write(content);
    } catch (e) {
      await out.abort();
      throw e;
    }
    await out.close();
    return stamp(await handle.getFile());
  }

  async remove(path: string): Promise<void> {
    const { directory, name } = await this.#place(path);
    await directory.removeEntry(name);
  }

  async #file(path: string, create = false): Promise<FileSystemFileHandle> {
    const { directory, name } = await this.#place(path, create);
    return directory.getFileHandle(name, { create });
  }

  async #place(path: string, create = false): Promise<{ directory: FileSystemDirectoryHandle; name: string }> {
    const names = path.split('/');
    const name = names.pop()!;
    let directory = this.#root;
    for (const next of names) directory = await directory.getDirectoryHandle(next, { create });
    return { directory, name };
  }
}

const stamp = (file: File): Stamp => `${file.lastModified}:${file.size}`;

// ---- audio ----

/** What the types of TypeScript do not say of these. */
type Outward = AudioContext & { setSinkId?(id: string): Promise<void> };
type Settings = MediaTrackSettings & { latency?: number; voiceIsolation?: boolean };
/** What a browser does to a voice in a call, all of which would spoil an instrument. */
const TOUCHES = { echoCancellation: 'エコー除去', noiseSuppression: '雑音の抑え', autoGainControl: '音量の自動', voiceIsolation: '声の抜き出し' };
const RAW = Object.fromEntries(Object.keys(TOUCHES).map((name) => [name, false])) as MediaTrackConstraints;
/** Seconds in which what comes in fades in or out: a step would click. */
const FADE = 0.01;
/** For a measure of the way out and back. */
const CLICKS = 3;
/** Under these ids Chrome lists the devices of the system a second time. */
const USUAL = 'default';
const AGAIN = [USUAL, 'communications'];

class PageAudio implements Audio {
  #context: Promise<AudioContext> | undefined;
  /** The same, once it is there. */
  #running: AudioContext | undefined;
  #ear: ((context: AudioContext) => AudioNode) | undefined;
  /** Where every voice goes in. The volume is behind it. */
  #voices: GainNode | undefined;
  #volume = 1;
  #conductor: AudioWorkletNode | undefined;
  /** What the clock was told before it was there. */
  #early: Course[] = [];
  #follower: ((at: Moment) => void) | undefined;
  #outlet: string | undefined;
  #sides: [number, number] = [0, 1];
  /** What leads the voices to their outlets, when these are not the first two. */
  #ways: AudioNode[] = [];
  /** Every voice hears it. Nothing goes into it while no device is open. */
  #inlet: GainNode | undefined;
  #open: { track: MediaStreamTrack; nodes: AudioNode[]; meters: AnalyserNode[] } | undefined;
  /** Counts what was asked for: a device that answers late may not be wanted any more. */
  #asked = 0;
  #meeting = new Meeting();

  constructor(ear?: (context: AudioContext) => AudioNode) {
    this.#ear = ear;
  }

  setVolume(gain: number): void {
    this.#volume = gain;
    // Along a short curve: a step would click.
    if (this.#voices) this.#voices.gain.setTargetAtTime(gain, this.#voices.context.currentTime, 0.01);
  }

  conduct(course: Course): void {
    if (this.#conductor) this.#conductor.port.postMessage(course);
    else this.#early.push(course);
  }

  follow(heard: (at: Moment) => void): void {
    this.#follower = heard;
  }

  async start(): Promise<Output> {
    const context = await this.#ready();
    await context.resume();
    return { sampleRate: context.sampleRate, latency: context.baseLatency + (context.outputLatency || 0), outlets: context.destination.maxChannelCount };
  }

  async play(sound: Sound): Promise<Playing> {
    const context = await this.#ready();
    return openVoice(sound, (processorOptions) => {
      const node = new AudioWorkletNode(context, 'onsa-voice', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions,
      });
      this.#inlet!.connect(node);
      node.connect(this.#voices!);
      if (this.#ear) node.connect(this.#ear(context));
      const port: VoicePort = { postMessage: (m) => node.port.postMessage(m), onmessage: null };
      node.port.onmessage = (e: MessageEvent<FromVoice>) => port.onmessage?.(e);
      node.onprocessorerror = () => {
        console.error('the audio processor fell');
        port.onmessage?.({ data: { type: 'ended', panic: { message: new TextEncoder().encode('音の処理器が止まりました'), file: new Uint8Array(), line: 0 } } });
      };
      return { port, close: () => { this.#inlet!.disconnect(node); node.disconnect(); node.port.close(); } };
    });
  }

  // ---- the devices (KT-47) ----

  async devices(): Promise<Devices> {
    const all = await navigator.mediaDevices?.enumerateDevices() ?? [];
    const of = (kind: MediaDeviceKind) => all.filter((d) => d.kind === kind && d.label !== '' && !AGAIN.includes(d.deviceId)).map((d) => ({ id: d.deviceId, name: d.label }));
    return { inlets: of('audioinput'), outlets: of('audiooutput'), usual: all.find((d) => d.kind === 'audiooutput' && d.deviceId === USUAL)?.label ?? '' };
  }

  async permit(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: RAW });
    for (const track of stream.getTracks()) track.stop();
  }

  changed(heard: () => void): void {
    // None in a page that did not come from this machine or over https.
    navigator.mediaDevices?.addEventListener('devicechange', heard);
  }

  async setOutlet(id: string | undefined): Promise<void> {
    const before = this.#outlet;
    this.#outlet = id;
    if (!this.#context || before === id) return;
    const context: Outward = await this.#context;
    try {
      // The next device may have fewer outlets than those that are used now.
      this.#lead(context, [0, 1]);
      if (!context.setSinkId) throw new Error('このブラウザは出口を選べません。Chrome で開いてください');
      await context.setSinkId(id ?? '');
    } catch (e) {
      this.#outlet = before;
      throw e;
    } finally {
      this.#lead(context, this.#sides);
    }
  }

  setSides(left: number, right: number): void {
    if (this.#sides[0] === left && this.#sides[1] === right) return;
    this.#sides = [left, right];
    void this.#context?.then((context) => this.#lead(context, this.#sides));
  }

  /** From the voices to the outlets. To the first two they go as they do without any choice. */
  #lead(context: AudioContext, sides: readonly [number, number]): void {
    const { destination } = context;
    const [left, right] = sides.map((s, i) => (s < destination.maxChannelCount ? s : i)) as [number, number];
    this.#voices!.disconnect();
    for (const node of this.#ways) node.disconnect();
    this.#ways = [];
    if (left === 0 && right === 1) {
      // With no outlet at all it is 0, and then no count can be set.
      if (destination.maxChannelCount > 0) destination.channelCount = Math.min(2, destination.maxChannelCount);
      destination.channelInterpretation = 'speakers';
      this.#voices!.connect(destination);
      return;
    }
    const count = Math.max(left, right) + 1;
    destination.channelCount = count;
    // By their numbers, and not mixed down as for a room.
    destination.channelInterpretation = 'discrete';
    const split = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
    const merge = new ChannelMergerNode(context, { numberOfInputs: count });
    split.connect(merge, 0, left);
    split.connect(merge, 1, right);
    this.#voices!.connect(split);
    merge.connect(destination);
    this.#ways = [split, merge];
  }

  async openInlet(id: string | undefined, ended: () => void): Promise<Inlet> {
    this.closeInlet();
    const asked = ++this.#asked;
    const context = await this.#ready();
    await context.resume();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...RAW, channelCount: { ideal: 2 }, ...(id !== undefined && { deviceId: { exact: id } }) } });
    const track = stream.getAudioTracks()[0]!;
    if (asked !== this.#asked) {
      track.stop();
      throw new Error('入口が替わりました');
    }
    const source = context.createMediaStreamSource(stream);
    const settings = track.getSettings() as Settings;
    const channels = Math.min(2, settings.channelCount ?? 2);
    const split = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
    const meters = Array.from({ length: channels }, () => new AnalyserNode(context, { fftSize: 2048 }));
    meters.forEach((meter, i) => split.connect(meter, i));
    source.connect(split);
    // Chrome puts the one side of a device with only one on two, and both together would be twice as loud (seen with the microphone of a Mac).
    if (channels === 1) split.connect(this.#inlet!, 0);
    else source.connect(this.#inlet!);
    this.#fade(1);
    this.#open = { track, nodes: [source, split], meters };
    track.addEventListener('ended', () => {
      if (this.#open?.track !== track) return;
      this.closeInlet();
      ended();
    });
    return { channels, latency: settings.latency, touched: Object.entries(TOUCHES).filter(([name]) => (settings as Record<string, unknown>)[name] === true).map(([, words]) => words) };
  }

  closeInlet(): void {
    this.#asked++;
    const open = this.#open;
    this.#open = undefined;
    if (!open) return;
    this.#fade(0);
    setTimeout(() => {
      for (const node of open.nodes) node.disconnect();
      open.track.stop();
    }, 3000 * FADE);
  }

  async measure(): Promise<number | undefined> {
    const context = await this.#ready();
    const found: number[] = [];
    for (let i = 0; i < CLICKS; i++) {
      const node = new AudioWorkletNode(context, 'onsa-way', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      this.#inlet!.connect(node);
      node.connect(this.#voices!);
      const heard = await new Promise<Float32Array[]>((resolve) => {
        node.port.onmessage = (e: MessageEvent<Float32Array[]>) => resolve(e.data);
        // The clock of the sound may rest: the device is gone.
        setTimeout(() => resolve([]), 3000);
      });
      this.#inlet!.disconnect(node);
      node.disconnect();
      const way = Echo.way(heard, context.sampleRate);
      if (way !== undefined) found.push(way / context.sampleRate);
    }
    // One alone may be something else in the room.
    return found.length > CLICKS / 2 ? middle(found) : undefined;
  }

  #fade(to: number): void {
    const { gain, context } = this.#inlet!;
    gain.cancelScheduledValues(context.currentTime);
    gain.setTargetAtTime(to, context.currentTime, FADE / 3);
  }

  incoming(): readonly number[] {
    return this.#open?.meters.map((meter) => {
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
    }) ?? [];
  }

  frameAt(time: number): number | undefined {
    const context = this.#running;
    if (!context) return undefined;
    const { contextTime, performanceTime } = context.getOutputTimestamp();
    // Both are 0 until the device has played.
    if (contextTime && performanceTime) this.#meeting.look(contextTime, performanceTime);
    const at = this.#meeting.at(time);
    return at === undefined ? undefined : at * context.sampleRate;
  }

  // Made at the first click: a context made before one starts suspended.
  #ready(): Promise<AudioContext> {
    return this.#context ??= (async () => {
      // It has the rate of this device, and keeps it when another one is chosen later.
      const context = new AudioContext({ latencyHint: 'interactive', ...(this.#outlet !== undefined && { sinkId: this.#outlet }) } as AudioContextOptions);
      try {
        await context.audioWorklet.addModule(new URL('../audio/worklet.ts', import.meta.url));
      } catch (e) {
        this.#context = undefined;
        await context.close();
        throw e;
      }
      this.#voices = new GainNode(context, { gain: this.#volume });
      this.#inlet = new GainNode(context, { gain: 0 });
      this.#lead(context, this.#sides);
      // A node that leads nowhere is not run.
      const conductor = this.#conductor = new AudioWorkletNode(context, 'onsa-conductor', { numberOfInputs: 0, numberOfOutputs: 1 });
      conductor.connect(context.destination);
      conductor.port.onmessage = (e: MessageEvent<Moment>) => this.#follower?.(e.data);
      for (const course of this.#early.splice(0)) this.conduct(course);
      this.#running = context;
      return context;
    })();
  }
}

// ---- MIDI (KT-48) ----

class PageMidi implements Midi {
  async allowed(): Promise<boolean> {
    // An older browser does not know the question.
    const answer = await navigator.permissions?.query({ name: 'midi' as PermissionName }).catch(() => undefined);
    return answer?.state === 'granted';
  }

  async open(ears: MidiEars): Promise<void> {
    if (!('requestMIDIAccess' in navigator)) throw new Error('このブラウザは MIDI の機器を使えません。Chrome で開いてください');
    const access = await navigator.requestMIDIAccess();
    const attach = () => {
      const there = [...access.inputs.values()].filter((p) => p.state === 'connected');
      for (const port of there) port.onmidimessage = (e) => {
        const [status = 0, a = 0, b = 0] = e.data ?? [];
        // SysEx and the messages of the system have no form in `midi.Message`.
        if (status >= 0x80 && status < 0xf0) ears.message(port.id, (status << 16) | (a << 8) | b, e.timeStamp);
      };
      ears.ports(there.map((p) => ({ id: p.id, name: p.name ?? p.id })));
    };
    access.onstatechange = attach;
    attach();
  }
}
