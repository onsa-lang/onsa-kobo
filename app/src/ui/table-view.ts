// The tables of the code as a grid (KT-39): a row for each list, a cell for each number. A press turns a cell on or
// off, a pull up or down makes its number another one, and the code has it when the hand is off.
import type { Table, TableSet } from '../wiring/tables.ts';
import { cellText, isSwitch, stepOf } from '../wiring/tables.ts';
import { drag } from './drag.ts';
import { h, put, set } from './dom.ts';

export interface TableHands {
  /** Other values for some cells of a row, by their places. */
  write(table: Table, row: number, changes: ReadonlyMap<number, number>): void;
  /** Out of sight, until it is asked for again. */
  hide(table: Table): void;
  /** To where the table is in the code. */
  reveal(table: Table): void;
}

export interface TableView {
  element: HTMLElement;
  draw(tables: TableSet | undefined): void;
  key(e: KeyboardEvent, command: boolean): boolean;
  focus(): void;
  held(): boolean;
}

/** Pixels for one step of a number. */
const PULL = 4;

interface Line {
  table: Table;
  row: number;
  switches: boolean;
  low: number;
  high: number;
  cells: HTMLElement[];
}

export function tableView(hands: TableHands): TableView {
  const element = h('div', { class: 'tables', hidden: true });
  let lines: Line[] = [];
  let form = '';
  /** The one that the keys are on. */
  let at: [line: number, column: number] = [0, 0];
  let draft: { line: number; values: Map<number, number> } | undefined;

  const valueAt = (line: number, column: number): number | undefined => (draft?.line === line ? draft.values.get(column) : undefined) ?? lines[line]!.table.rows[lines[line]!.row]![column]?.value;

  const drawLine = (index: number) => {
    const { table, row, switches, low, high, cells } = lines[index]!;
    const step = stepOf(table);
    cells.forEach((cell, k) => {
      const own = table.rows[row]![k]!;
      const value = valueAt(index, k);
      const words = value === undefined ? own.text : draft?.line === index && draft.values.has(k) ? cellText(table, value) : own.text;
      cell.classList.toggle('on', value !== undefined && value !== 0);
      cell.classList.toggle('fixed', value === undefined);
      if (!switches && !cell.querySelector('input')) put(cell, words);
      const part = value === undefined ? 0 : Math.min(1, Math.max(0, (value - low) / (high - low || step)));
      set(cell, {
        style: switches ? undefined : `--part: ${part.toFixed(3)}`, tabindex: index === at[0] && k === at[1] ? '0' : '-1',
        ...(switches ? { 'aria-checked': value ? 'true' : 'false' } : { 'aria-valuenow': value, 'aria-valuetext': words }),
        title: `${table.name}${table.rows.length > 1 ? `[${row}]` : ''}[${k}] = ${words}`,
      });
    });
  };

  const draw = (now: TableSet | undefined) => {
    set(element, { hidden: !now });
    if (!now) return;
    const all = now.tables.flatMap((table) => table.rows.map((r, row): Line => {
      const values = r.flatMap((c) => c.value ?? []);
      const [low, high] = [Math.min(...values), Math.max(...values)];
      // Of keys that are near each other, the bars would all be as high from 0.
      return { table, row, switches: isSwitch(table), low: low > high / 2 ? low - 0.3 * (high - low) : Math.min(0, low), high, cells: [] };
    }));
    const next = JSON.stringify([now.flow, all.map((l) => [l.table.file, l.table.name, l.row, l.switches, l.table.rows[l.row]!.length])]);
    if (next === form) lines = all.map((l, i) => ({ ...l, cells: lines[i]!.cells }));
    else {
      form = next;
      lines = all;
      draft = undefined;
      at = [0, 0];
      let long = -1;
      put(element, ...lines.flatMap((line, i) => {
        const { table, row, switches } = line;
        const count = table.rows[row]!.length;
        line.cells = Array.from({ length: count }, (_, k) => h('div', { class: `cell${switches ? ' switch' : ''}`, role: switches ? 'checkbox' : 'spinbutton', 'data-line': i, 'data-column': k }));
        // The numbers of the steps stand over each run of rows that are as long.
        const head = count === long ? [] : [h('div', { class: 'steps', 'aria-hidden': 'true' }, h('span', { class: 'name' }), ...Array.from({ length: count }, (_, k) => h('span', {}, k % 4 === 0 && String(k + 1))))];
        long = count;
        return [...head, h('div', { class: 'row', role: 'group', 'aria-label': table.name },
          h('button', { class: 'plain name', title: 'コードのその行を見る', onclick: () => hands.reveal(table) }, `${table.name}${table.rows.length > 1 ? `[${row}]` : ''}`), ...line.cells,
          row === 0 && h('button', { class: 'plain hide', 'aria-label': `${table.name} を出さない`, title: 'この表を、升目に出さない。コードは変わらず、「ここに出る物」から戻せます', onclick: () => hands.hide(table) }, '出さない'))];
      }));
    }
    lines.forEach((_, i) => drawLine(i));
  };

  const keep = () => {
    const done = draft;
    draft = undefined;
    if (!done) return;
    const { table, row } = lines[done.line]!;
    const changes = new Map([...done.values].filter(([k, v]) => table.rows[row]![k]!.value !== v));
    drawLine(done.line);
    if (changes.size > 0) hands.write(table, row, changes);
  };
  const put1 = (line: number, column: number, value: number) => {
    draft = { line, values: new Map([[column, Number(cellText(lines[line]!.table, value).replace('true', '1').replace('false', '0'))]]) };
    keep();
  };
  const placeOf = (e: Element | null): [number, number] | undefined => {
    const cell = e?.closest<HTMLElement>('.tables .cell');
    return cell ? [Number(cell.dataset.line), Number(cell.dataset.column)] : undefined;
  };
  const go = (to: [number, number], focus = true) => {
    const from = at[0];
    at = to;
    if (lines[from]) drawLine(from);
    drawLine(to[0]);
    if (focus) lines[to[0]]!.cells[to[1]]!.focus({ preventScroll: false });
  };

  drag(element, (e) => {
    const place = placeOf(e.target as Element);
    if (!place) return undefined;
    const [line, column] = place;
    const value = valueAt(line, column);
    go(place);
    if (value === undefined) return undefined;
    const { switches, table } = lines[line]!;
    if (switches) {
      // What the first cell becomes, all others under the hand become.
      const to = value ? 0 : 1;
      draft = { line, values: new Map([[column, to]]) };
      drawLine(line);
      let last = column;
      return {
        move(x, y) {
          const over = placeOf(document.elementFromPoint?.(e.clientX + x, e.clientY + y) ?? null);
          if (!over || over[0] !== line) return;
          for (let k = Math.min(last, over[1]); k <= Math.max(last, over[1]); k++) if (valueAt(line, k) !== undefined) draft!.values.set(k, to);
          last = over[1];
          drawLine(line);
        },
        end: keep,
      };
    }
    return {
      move(_, y) {
        const next = Number(cellText(table, value - Math.round(y / PULL) * stepOf(table)));
        draft = { line, values: new Map([[column, next]]) };
        drawLine(line);
      },
      end: keep,
    };
  });

  /** The number can be typed too, also into a cell that a press only turns on and off. */
  const type = ([line, column]: [number, number], begin?: string) => {
    const { table, row, cells } = lines[line]!;
    const cell = cells[column]!;
    const own = table.rows[row]![column]!;
    if (own.value === undefined || table.ty === 'Bool' || cell.querySelector('input')) return;
    let over = false;
    const done = (take: boolean) => {
      if (over) return;
      over = true;
      const value = field.value.trim() === '' ? NaN : Number(field.value);
      field.remove();
      if (take && Number.isFinite(value)) put1(line, column, value);
      drawLine(line);
    };
    const field: HTMLInputElement = h('input', { type: 'text', inputmode: 'decimal', value: begin ?? own.text, 'aria-label': cell.title, onblur: () => done(true), onkeydown: (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      done(e.key === 'Enter');
      cell.focus({ preventScroll: true });
    } });
    put(cell, field);
    field.focus();
    if (begin === undefined) field.select();
  };
  element.addEventListener('dblclick', (e) => {
    const place = placeOf(e.target as Element);
    if (place && !lines[place[0]]!.switches) type(place);
  });

  return {
    element, draw,
    focus: () => lines[at[0]]?.cells[at[1]]?.focus({ preventScroll: true }),
    held: () => draft !== undefined,
    key(e, command) {
      const line = lines[at[0]];
      if (command || e.altKey || !line || draft) return false;
      const value = valueAt(...at);
      const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      if (step && e.shiftKey && step[0] !== 0 && !line.switches) {
        if (value !== undefined) put1(...at, value - step[0]! * stepOf(line.table));
      } else if (step) {
        const to = Math.min(lines.length - 1, Math.max(0, at[0] + step[0]!));
        go([to, Math.min(lines[to]!.cells.length - 1, Math.max(0, at[1] + step[1]!))]);
      } else if (e.key === ' ' && line.switches) {
        if (value !== undefined) put1(...at, value ? 0 : 1);
      } else if (e.key === 'Enter') type(at);
      else if (/^[-\d]$/.test(e.key)) type(at, e.key);
      else return false;
      return true;
    },
  };
}

/** The first table in small, for its row among the others. */
export function smallOf(tables: TableSet): string {
  return tables.tables.map((t) => t.name).join('、');
}
