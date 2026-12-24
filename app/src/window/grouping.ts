// The groups of the boxes of one flow (KT-42): which there are now, and what a hand does to them. It knows no screen
// (KD-23), and the code knows nothing of it.
import type { CheckResult } from '../compiler/checker.ts';
import type { Diagram } from '../wiring/diagram.ts';
import { diagramOf, renamedBoxes } from '../wiring/diagram.ts';
import type { Group, KeptGroup } from '../wiring/groups.ts';
import { freeName, groupsOf } from '../wiring/groups.ts';
import { MASTER, columnsOf } from '../wiring/mixer.ts';

/** Where the check and the kept groups are. */
export interface Desk {
  check(): CheckResult;
  /** `undefined`: no hand has changed them, and they come from the wires. */
  kept(): readonly KeptGroup[] | undefined;
  keep(groups: readonly KeptGroup[] | undefined): void;
}

export class Grouping {
  /** The whole one, with no group folded. */
  diagram: Diagram = { boxes: [], wires: [] };
  groups: readonly Group[] = [];
  #flow: string;
  #desk: Desk;
  /** The boxes that are columns of the mixer. */
  columns: readonly string[] = [];
  #heard = new Set<() => void>();

  constructor(flow: string, desk: Desk) {
    this.#flow = flow;
    this.#desk = desk;
    this.update();
  }

  /** Hears what a hand did to the groups. */
  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** The code was checked, or the kept groups are others. While the code cannot be read, all stays as it was. */
  update(): void {
    const { shapes, files } = this.#desk.check();
    const shape = shapes.find((s) => s.path === this.#flow);
    if (shape?.read) {
      const next = diagramOf(shape, files[shape.file] ?? '');
      const names = renamedBoxes(this.diagram, next);
      this.diagram = next;
      this.columns = columnsOf(shape, shapes, files).map((c) => c.id).filter((id) => id !== MASTER);
      const kept = this.#desk.kept();
      if (names.size > 0 && kept?.some((g) => g.boxes.some((b) => names.has(b)))) this.#desk.keep(kept.map((g) => ({ ...g, boxes: g.boxes.map((b) => names.get(b) ?? b) })));
    }
    this.groups = groupsOf(this.diagram, this.columns, this.#desk.kept());
  }

  of(box: string): Group | undefined {
    return this.groups.find((g) => g.boxes.includes(box));
  }

  /** A hand has made groups, or changed those from the wires. */
  get made(): boolean {
    return this.#desk.kept() !== undefined;
  }

  change(name: string, to: Partial<Pick<Group, 'hue' | 'folded'>>): void {
    this.#put(this.groups.map((g) => (g.name === name ? { ...g, ...to } : g)));
  }

  /** The name that it would get: no two groups have the same. */
  nameFor(name: string, to: string): string {
    return freeName(to.trim() || name, this.groups.filter((g) => g.name !== name));
  }

  rename(name: string, to: string): void {
    const free = this.nameFor(name, to);
    this.#put(this.groups.map((g) => (g.name === name ? { ...g, name: free } : g)));
  }

  /** The boxes go into this group, or into none. */
  move(boxes: readonly string[], to: string | undefined): void {
    this.#put(this.groups.map((g) => ({ ...g, boxes: [...g.boxes.filter((b) => !boxes.includes(b)), ...(g.name === to ? boxes : [])] })), to === undefined ? boxes : []);
  }

  /** A new group of them. Returns its name. */
  make(boxes: readonly string[]): string {
    const name = freeName('組', this.groups);
    const others = this.groups.map((g) => ({ ...g, boxes: g.boxes.filter((b) => !boxes.includes(b)) }));
    this.#put([...others, { name, hue: Math.round(200 + 137.5 * (others.length + 1)) % 360, boxes: [...boxes] }]);
    return name;
  }

  /** The boxes stay, and are in no group. */
  dissolve(name: string): void {
    this.#put(this.groups.filter((g) => g.name !== name), this.groups.find((g) => g.name === name)?.boxes);
  }

  /** As the wires say, whatever a hand has done. */
  reset(): void {
    this.#desk.keep(undefined);
    this.#tell();
  }

  /** `free`: put into none by hand. What is so already stays so, and names that the code has no more are kept too. */
  #put(groups: readonly Group[], free: readonly string[] = []): void {
    const inOne = new Set(groups.flatMap((g) => g.boxes));
    const there = new Set(this.diagram.boxes.map((b) => b.id));
    const kept = this.#desk.kept() ?? [];
    const gone = (name: string | undefined) => kept.find((g) => g.name === name)?.boxes.filter((b) => !there.has(b)) ?? [];
    const out = [...new Set([...kept.find((g) => g.name === undefined)?.boxes ?? [], ...free])].filter((b) => !inOne.has(b));
    this.#desk.keep([
      ...groups.filter((g) => g.boxes.length > 0).map(({ name, hue, boxes, folded }) => ({ name, hue, boxes: [...boxes, ...gone(name).filter((b) => !inOne.has(b))], ...(folded && { folded }) })),
      ...(out.length > 0 ? [{ boxes: out }] : []),
    ]);
    this.#tell();
  }

  #tell(): void {
    this.update();
    for (const heard of [...this.#heard]) heard();
  }
}
