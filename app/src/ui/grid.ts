// Windows that fill what is seen, none on another: columns, and cells one below the other in each (KD-21). Only the
// numbers; the surface draws them. Widths and heights are shares, so they hold for every size of the page.
export interface Cell {
  id: string;
  height: number;
}

export interface Column {
  width: number;
  cells: Cell[];
}

export type Grid = readonly Column[];
export type Side = 'left' | 'right' | 'top' | 'bottom' | 'middle';

/** From 0 to 1 of what is seen. */
export interface Share {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A window that is easy to work in. The grid comes as near to it as it can. */
const GOOD = { width: 560, height: 360 };

export function columnsFor(count: number, view: { width: number; height: number }): number {
  let best = 1;
  let most = 0;
  for (let columns = 1; columns <= count; columns++) {
    const fits = Math.min(view.width / columns / GOOD.width, view.height / Math.ceil(count / columns) / GOOD.height);
    if (fits > most) [best, most] = [columns, fits];
  }
  return best;
}

const sum = (all: number[]) => all.reduce((s, v) => s + v, 0);
const mean = (all: number[]) => (all.length ? sum(all) / all.length : 1);

/** A new one: in a column of its own while there is room, else in the emptiest one. The others keep their order. */
export function withCell(grid: Grid, id: string, view: { width: number; height: number }): Grid {
  const count = sum(grid.map((c) => c.cells.length)) + 1;
  if (grid.length < columnsFor(count, view)) return [...grid, { width: mean(grid.map((c) => c.width)), cells: [{ id, height: 1 }] }];
  const least = Math.min(...grid.map((c) => c.cells.length));
  const at = grid.findLastIndex((c) => c.cells.length === least);
  return grid.map((c, i) => (i === at ? { ...c, cells: [...c.cells, { id, height: mean(c.cells.map((e) => e.height)) }] } : c));
}

export const withoutCell = (grid: Grid, id: string): Grid =>
  grid.map((c) => ({ ...c, cells: c.cells.filter((e) => e.id !== id) })).filter((c) => c.cells.length > 0);

/** Puts one beside another, or in the place of each other. */
export function movedTo(grid: Grid, id: string, other: string, side: Side): Grid {
  if (id === other) return grid;
  if (side === 'middle') {
    const swap = (e: string) => (e === id ? other : e === other ? id : e);
    return grid.map((c) => ({ ...c, cells: c.cells.map((e) => ({ ...e, id: swap(e.id) })) }));
  }
  return withoutCell(grid, id).flatMap((c) => {
    const at = c.cells.findIndex((e) => e.id === other);
    if (at < 0) return [c];
    if (side === 'left' || side === 'right') {
      const halves = [{ width: c.width / 2, cells: [{ id, height: 1 }] }, { ...c, width: c.width / 2 }];
      return side === 'left' ? halves : halves.reverse();
    }
    const half = c.cells[at]!.height / 2;
    const both = [{ id, height: half }, { id: other, height: half }];
    return [{ ...c, cells: [...c.cells.slice(0, at), ...(side === 'top' ? both : both.reverse()), ...c.cells.slice(at + 1)] }];
  });
}

/** Moves the line after a column, or after a cell of one, by a share of the whole. */
export function pushed(grid: Grid, column: number, cell: number | undefined, by: number, least: number): Grid {
  const push = (sizes: number[], at: number) => {
    const all = sum(sizes);
    const both = sizes[at]! + sizes[at + 1]!;
    const floor = Math.min(least * all, both / 2);
    const first = Math.min(both - floor, Math.max(floor, sizes[at]! + by * all));
    return sizes.map((s, i) => (i === at ? first : i === at + 1 ? both - first : s));
  };
  if (cell === undefined) {
    const widths = push(grid.map((c) => c.width), column);
    return grid.map((c, i) => ({ ...c, width: widths[i]! }));
  }
  return grid.map((c, i) => {
    if (i !== column) return c;
    const heights = push(c.cells.map((e) => e.height), cell);
    return { ...c, cells: c.cells.map((e, k) => ({ ...e, height: heights[k]! })) };
  });
}

export const evened = (grid: Grid): Grid => grid.map((c) => ({ width: 1, cells: c.cells.map((e) => ({ ...e, height: 1 })) }));

export function shares(grid: Grid): Map<string, Share> {
  const all = new Map<string, Share>();
  const width = sum(grid.map((c) => c.width));
  let x = 0;
  for (const column of grid) {
    const height = sum(column.cells.map((e) => e.height));
    let y = 0;
    for (const cell of column.cells) {
      all.set(cell.id, { x, y, width: column.width / width, height: cell.height / height });
      y += cell.height / height;
    }
    x += column.width / width;
  }
  return all;
}

/** The window under a point, and which side of it. */
export function under(grid: Grid, x: number, y: number): { id: string; side: Side } | undefined {
  for (const [id, s] of shares(grid)) {
    const [a, b] = [(x - s.x) / s.width, (y - s.y) / s.height];
    if (a < 0 || a > 1 || b < 0 || b > 1) continue;
    const near = [['left', a], ['right', 1 - a], ['top', b], ['bottom', 1 - b]] as [Side, number][];
    const [side, far] = near.reduce((p, n) => (n[1] < p[1] ? n : p));
    return { id, side: far < 0.22 ? side : 'middle' };
  }
  return undefined;
}

/** The part of a window that another would take. */
export function half({ x, y, width, height }: Share, side: Side): Share {
  switch (side) {
    case 'left': return { x, y, width: width / 2, height };
    case 'right': return { x: x + width / 2, y, width: width / 2, height };
    case 'top': return { x, y, width, height: height / 2 };
    case 'bottom': return { x, y: y + height / 2, width, height: height / 2 };
    case 'middle': return { x, y, width, height };
  }
}
