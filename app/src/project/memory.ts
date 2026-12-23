// A folder that is not on a disk: the examples open in one, and the tests use it to play the other editor.
import type { Folder, Stamp } from '../host/host.ts';

export class MemoryFolder implements Folder {
  readonly name: string;
  readonly files: Map<string, string>;
  writes = 0;
  beforeWrite: (() => void) | undefined;

  constructor(name: string, files: Readonly<Record<string, string>>) {
    this.name = name;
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

  async write(path: string, text: string): Promise<Stamp> {
    this.beforeWrite?.();
    this.files.set(path, text);
    this.writes++;
    return `=${text}`;
  }
}
