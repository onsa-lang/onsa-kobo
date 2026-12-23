// A folder that is not on a disk: the examples open in one, and the tests use it to play the other editor.
import type { Folder, Stamp } from '../host/host.ts';

export class MemoryFolder implements Folder {
  readonly name: string;
  readonly passing: boolean;
  readonly files: Map<string, string>;
  /** What is no text of the project. */
  readonly made = new Map<string, Uint8Array>();
  writes = 0;
  beforeWrite: (() => void) | undefined;

  constructor(name: string, files: Readonly<Record<string, string>>, passing = false) {
    this.name = name;
    this.passing = passing;
    this.files = new Map(Object.entries(files));
  }

  async list(): Promise<Map<string, Stamp>> {
    return new Map([...this.files].map(([path, text]) => [path, `=${text}`]));
  }

  async read(path: string): Promise<{ text: string; stamp: Stamp }> {
    const text = this.files.get(path);
    if (text === undefined) throw new Error(`${path} がありません`);
    return { text, stamp: `=${text}` };
  }

  async remove(path: string): Promise<void> {
    if (!this.files.delete(path)) throw new Error(`${path} がありません`);
  }

  async write(path: string, text: string | Uint8Array): Promise<Stamp> {
    if (typeof text !== 'string') {
      this.made.set(path, text);
      return `=${text.length}`;
    }
    this.beforeWrite?.();
    this.files.set(path, text);
    this.writes++;
    return `=${text}`;
  }
}
