// The one place that holds the text of a project. Editors, the compiler and the folder all read and write
// here, so two views of a file share one text and no part of the screen owns it.
import type { Folder, Stamp } from '../host/host.ts';
import type { Tree } from '../compiler/protocol.ts';
import { isOwnFile, isProjectFile } from '../host/paths.ts';

export interface SourceFile {
  text: string;
  /** The text on the disk when it was last read or written. Differs from `text` while there are unsaved changes. */
  saved: string;
  /** Empty when the file is not on the disk. */
  stamp: Stamp;
  /** The text now on the disk, when both sides changed: the user has to choose. `null`: the file is gone. */
  theirs?: string | null;
}

export type ProjectEvent =
  /** `by` is the view that made the change, which need not hear it again. */
  | { type: 'text'; path: string; by: unknown }
  /** Which files there are, which are unsaved, and which wait for a choice. */
  | { type: 'files' };

export class Project {
  readonly name: string;
  #folder: Folder;
  #files = new Map<string, SourceFile>();
  #heard = new Set<(event: ProjectEvent) => void>();
  #disk: Promise<unknown> = Promise.resolve();

  private constructor(folder: Folder) {
    this.name = folder.name;
    this.#folder = folder;
  }

  static async open(folder: Folder): Promise<Project> {
    const project = new Project(folder);
    await project.refresh();
    return project;
  }

  /** Returns what stops listening. */
  listen(heard: (event: ProjectEvent) => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  get paths(): string[] {
    return [...this.#files.keys()].sort();
  }

  file(path: string): Readonly<SourceFile> | undefined {
    return this.#files.get(path);
  }

  unsaved(path: string): boolean {
    const file = this.#files.get(path);
    return !!file && file.text !== file.saved;
  }

  get conflicts(): string[] {
    return this.paths.filter((p) => this.#files.get(p)!.theirs !== undefined);
  }

  /** What the compiler reads: the text on the screen, saved or not. */
  tree(): Tree {
    return Object.fromEntries([...this.#files].filter(([path]) => !isOwnFile(path)).map(([path, file]) => [path, file.text]));
  }

  edit(path: string, text: string, by?: unknown): void {
    const file = this.#files.get(path);
    if (!file || file.text === text) return;
    const before = this.unsaved(path);
    file.text = text;
    this.#tell({ type: 'text', path, by });
    if (before !== this.unsaved(path)) this.#tell({ type: 'files' });
  }

  /** Like `edit`, for a file that may not be there yet. It comes to the disk at the next save. */
  put(path: string, text: string, by?: unknown): void {
    if (!this.#files.has(path)) this.#files.set(path, { text: '', saved: '', stamp: '' });
    this.edit(path, text, by);
  }

  /**
   * Writes the unsaved files. A file that someone else wrote meanwhile is not written: it becomes a
   * conflict. Resolves with the files that wait for a choice.
   */
  save(): Promise<string[]> {
    return this.#onDisk(async () => {
      try {
        // Looks first, so that a file changed on both sides is found before it is written.
        await this.#read();
        for (const [path, file] of this.#files) {
          if (file.theirs !== undefined || file.text === file.saved) continue;
          const { text } = file;
          file.stamp = await this.#folder.write(path, text);
          file.saved = text;
        }
      } finally {
        this.#tell({ type: 'files' });
      }
      return this.conflicts;
    });
  }

  get passing(): boolean {
    return this.#folder.passing ?? false;
  }

  /** Files that are made from the sources and are none of the project (`skipsDirectory`). */
  writeMade(directory: string, files: Readonly<Record<string, Uint8Array<ArrayBuffer>>>): Promise<void> {
    return this.#onDisk(async () => {
      for (const [name, bytes] of Object.entries(files)) await this.#folder.write(`${directory}/${name}`, bytes);
    });
  }

  /** Reads what others changed on the disk. Unsaved text is never replaced. */
  refresh(): Promise<void> {
    return this.#onDisk(async () => {
      if (await this.#read()) this.#tell({ type: 'files' });
    });
  }

  /** Makes a file, on the disk at once. */
  create(path: string, text = ''): Promise<void> {
    return this.#onDisk(async () => {
      await this.#read();
      this.#free(path);
      this.#files.set(path, { text, saved: text, stamp: await this.#folder.write(path, text) });
      this.#tell({ type: 'files' });
    });
  }

  /** The text goes along as it is, saved or not. What other files say of the old name stays. */
  rename(path: string, to: string): Promise<void> {
    return this.#onDisk(async () => {
      const file = await this.#untouched(path);
      this.#free(to);
      const stamp = await this.#folder.write(to, file.saved);
      this.#files.set(to, { text: file.text, saved: file.saved, stamp });
      this.#tell({ type: 'files' });
      // Last, so that a failure leaves two files and not none.
      if (file.stamp !== '') await this.#folder.remove(path);
      this.#files.delete(path);
      this.#tell({ type: 'files' });
    });
  }

  /** Off the disk for good. */
  remove(path: string): Promise<void> {
    return this.#onDisk(async () => {
      const file = await this.#untouched(path);
      if (file.stamp !== '') await this.#folder.remove(path);
      this.#files.delete(path);
      this.#tell({ type: 'files' });
    });
  }

  /** The file, when the disk still has what this project last saw there. */
  async #untouched(path: string): Promise<SourceFile> {
    const before = this.#files.get(path);
    const { stamp } = before ?? {};
    if (await this.#read()) this.#tell({ type: 'files' });
    const file = this.#files.get(path);
    if (!file || file !== before || file.stamp !== stamp || file.theirs !== undefined) {
      throw new Error(`${path} は、ほかのエディタで変わりました。中身を見てから、もう一度してください`);
    }
    return file;
  }

  #free(path: string): void {
    if (!isProjectFile(path) || path.includes('\\') || path.split('/').some((p) => p === '' || p.startsWith('.')) || path.startsWith('target/')) {
      throw new Error(`${path} は、プロジェクトのファイルの名前にできません`);
    }
    // The disk of a Mac takes `A.onsa` and `a.onsa` for one file.
    const same = this.paths.find((p) => p.toLowerCase() === path.toLowerCase());
    if (same) throw new Error(`${same} が既にあります`);
  }

  /** The answer to a conflict. `mine` is written at the next save. */
  settle(path: string, choice: 'mine' | 'theirs'): void {
    const file = this.#files.get(path);
    if (!file || file.theirs === undefined) return;
    const { theirs } = file;
    delete file.theirs;
    if (choice === 'theirs' && theirs === null) {
      this.#files.delete(path);
    } else if (choice === 'theirs' && file.text !== theirs) {
      file.text = file.saved;
      this.#tell({ type: 'text', path, by: undefined });
    }
    this.#tell({ type: 'files' });
  }

  /** True when something changed besides the text of a file. */
  async #read(): Promise<boolean> {
    const listed = await this.#folder.list();
    let changed = false;
    for (const [path, stamp] of listed) {
      const file = this.#files.get(path);
      if (file && file.stamp === stamp) continue;
      const read = await this.#folder.read(path);
      if (!file) {
        this.#files.set(path, { text: read.text, saved: read.text, stamp: read.stamp });
        changed = true;
        continue;
      }
      file.stamp = read.stamp;
      if (read.text === file.saved && file.theirs === undefined) continue;
      changed = true;
      // `edit` may have run while the file was read, so look at the text only now.
      const mine = file.text !== file.saved && file.text !== read.text;
      file.saved = read.text;
      if (mine) {
        file.theirs = read.text;
      } else {
        delete file.theirs;
        if (file.text !== read.text) {
          file.text = read.text;
          this.#tell({ type: 'text', path, by: undefined });
        }
      }
    }
    for (const [path, file] of [...this.#files]) {
      // An empty stamp: the disk is known not to have it.
      if (listed.has(path) || file.stamp === '') continue;
      changed = true;
      if (file.text === file.saved) {
        this.#files.delete(path);
      } else {
        file.theirs = null;
        file.stamp = '';
      }
    }
    return changed;
  }

  // One at a time: a refresh in the middle of a save would see its own writes as someone else's.
  #onDisk<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#disk.then(work);
    this.#disk = result.catch(() => {});
    return result;
  }

  #tell(event: ProjectEvent): void {
    for (const heard of [...this.#heard]) heard(event);
  }
}
