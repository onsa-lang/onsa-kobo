// The MIDI devices of the tests: a test plugs them in and plays them.
import type { Device, Midi, MidiEars } from '../src/host/host.ts';

export class NodeMidi implements Midi {
  granted = false;
  there: Device[] = [];
  #ears: MidiEars | undefined;

  async allowed(): Promise<boolean> {
    return this.granted;
  }

  async open(ears: MidiEars): Promise<void> {
    this.granted = true;
    this.#ears = ears;
    ears.ports(this.there);
  }

  plug(...there: Device[]): void {
    this.there = there;
    this.#ears?.ports(there);
  }

  play(port: string, message: number, at = 0): void {
    this.#ears?.message(port, message, at);
  }
}
