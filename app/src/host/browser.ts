// The page's side of the port (host.ts). Nothing else in the app touches these browser APIs.
import type { Course, Moment } from '../audio/clock.ts';
import type { FromVoice, VoicePort } from '../audio/voice.ts';
import { openVoice } from '../audio/voice.ts';
import type { Audio, Files, Folder, Host, LastFolder, Midi, Output, Playing, Sound, Stamp } from './host.ts';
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

class PageAudio implements Audio {
  #context: Promise<AudioContext> | undefined;
  #ear: ((context: AudioContext) => AudioNode) | undefined;
  /** Where every voice goes in. The volume is behind it. */
  #voices: GainNode | undefined;
  #volume = 1;
  #conductor: AudioWorkletNode | undefined;
  /** What the clock was told before it was there. */
  #early: Course[] = [];
  #follower: ((at: Moment) => void) | undefined;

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
    return { sampleRate: context.sampleRate, latency: context.baseLatency + (context.outputLatency || 0) };
  }

  async play(sound: Sound): Promise<Playing> {
    const context = await this.#ready();
    return openVoice(sound, (processorOptions) => {
      const node = new AudioWorkletNode(context, 'onsa-voice', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions,
      });
      node.connect(this.#voices!);
      if (this.#ear) node.connect(this.#ear(context));
      const port: VoicePort = { postMessage: (m) => node.port.postMessage(m), onmessage: null };
      node.port.onmessage = (e: MessageEvent<FromVoice>) => port.onmessage?.(e);
      node.onprocessorerror = () => {
        console.error('the audio processor fell');
        port.onmessage?.({ data: { type: 'ended', panic: { message: new TextEncoder().encode('音の処理器が止まりました'), file: new Uint8Array(), line: 0 } } });
      };
      return { port, close: () => { node.disconnect(); node.port.close(); } };
    });
  }

  // Made at the first click: a context made before one starts suspended.
  #ready(): Promise<AudioContext> {
    return this.#context ??= (async () => {
      const context = new AudioContext({ latencyHint: 'interactive' });
      try {
        await context.audioWorklet.addModule(new URL('../audio/worklet.ts', import.meta.url));
      } catch (e) {
        this.#context = undefined;
        await context.close();
        throw e;
      }
      this.#voices = new GainNode(context, { gain: this.#volume });
      this.#voices.connect(context.destination);
      // A node that leads nowhere is not run.
      const conductor = this.#conductor = new AudioWorkletNode(context, 'onsa-conductor', { numberOfInputs: 0, numberOfOutputs: 1 });
      conductor.connect(context.destination);
      conductor.port.onmessage = (e: MessageEvent<Moment>) => this.#follower?.(e.data);
      for (const course of this.#early.splice(0)) this.conduct(course);
      return context;
    })();
  }
}

// ---- MIDI: the port only. No part of stage 1 calls it (KT-6) ----

class PageMidi implements Midi {
  async listen(heard: (message: number) => void): Promise<() => void> {
    const access = await navigator.requestMIDIAccess();
    const hear = (e: MIDIMessageEvent) => {
      const [status = 0, a = 0, b = 0] = e.data ?? [];
      // SysEx and the system messages have no form in `midi.Message`.
      if (status >= 0x80 && status < 0xf0) heard((status << 16) | (a << 8) | b);
    };
    const attach = () => { for (const input of access.inputs.values()) input.onmidimessage = hear; };
    attach();
    access.onstatechange = attach;
    return () => {
      access.onstatechange = null;
      for (const input of access.inputs.values()) input.onmidimessage = null;
    };
  }
}
