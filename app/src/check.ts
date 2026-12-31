// The way through stages 1 to 6 in a real browser, in one press: `http://localhost:5170/?check` (KT-7, KT-10 to KT-15, KT-20 to KT-22, KT-28, KT-33, KT-41, KT-47, KT-48, KT-50 to KT-54). The tests
// in Node cannot see the Worker, the AudioWorklet, the clock of the sound and the files of the browser.
import { PageFolder, browserHost } from './host/browser.ts';
import type { App } from './ui/app.ts';
import type { Device, Host } from './host/host.ts';
import { LAYOUT } from './host/paths.ts';
import { noteOff, noteOn } from './audio/notes.ts';
import { h, put } from './ui/dom.ts';
import { formsOf } from './compiler/export.ts';
import { MemoryFolder } from './project/memory.ts';
import { Project } from './project/project.ts';

let context: AudioContext | undefined;
let ear: AnalyserNode | undefined;
/** The last 0.3 to 0.7 seconds, with every sample. */
let tape: AnalyserNode | undefined;

/** A keyboard that is not there: a step plugs it in and plays it. The devices of the user go on beside it. */
const PLUGGED = { id: 'check', name: '確かめの鍵盤' };
let keys: { plug(on: boolean): void; play(message: number, at: number): void } | undefined;
/** The next opening asks nothing of the user, and finds only that one. */
let alone = false;

/** The page's own host, with an ear on the voices. The volume is behind it and changes nothing here. */
const page = browserHost((made) => {
  if (!ear) {
    context = made;
    ear = new AnalyserNode(made, { fftSize: 256 });
    tape = new AnalyserNode(made, { fftSize: 32768 });
    ear.connect(tape);
  }
  return ear;
});
export const host: Host = {
  ...page,
  midi: {
    allowed: () => page.midi.allowed(),
    async open(ears) {
      let [own, on]: [readonly Device[], boolean] = [[], alone];
      const tell = () => ears.ports(on ? [...own, PLUGGED] : own);
      keys = { plug: (now) => { on = now; tell(); }, play: (message, at) => ears.message(PLUGGED.id, message, at) };
      if (!alone) await page.midi.open({ ports: (ports) => { own = ports; tell(); }, message: ears.message });
      else tell();
    },
  },
};

function loudness(): number {
  if (!ear) return 0;
  const samples = new Float32Array(ear.fftSize);
  ear.getFloatTimeDomainData(samples);
  return samples.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
}

/** How often the output had nothing to play, because a block came too late. `undefined`: this browser does not say. */
function late(): number | undefined {
  // By its name in the draft of the standard, and the one that Chrome had first.
  const { playbackStats, playoutStats } = context as unknown as { playbackStats?: { underrunEvents?: number }; playoutStats?: { fallbackFramesEvents?: number } };
  return playbackStats?.underrunEvents ?? playoutStats?.fallbackFramesEvents;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Milliseconds until it holds. Looks at every turn of the loop and not at every frame of the screen. */
async function until(trouble: string, holds: () => boolean, limit = 10_000): Promise<number> {
  const from = performance.now();
  const { port1, port2 } = new MessageChannel();
  try {
    while (!holds()) {
      if (performance.now() - from > limit) throw new Error(`${limit / 1000} 秒待っても、${trouble}`);
      await new Promise((resolve) => {
        port1.onmessage = resolve;
        port2.postMessage(0);
      });
    }
  } finally {
    port1.close();
  }
  return performance.now() - from;
}

/** The steps from the one that plays to the one before it stops: they go on with one sound. */
const PLAYS_ON = new Set(['鳴らす', 'つまみを回す', '面を行き来しても鳴り続ける', '書き間違いが見え、前の音が続く', '直すと誤りが消える', '続きの候補が出て、Tab で入る', 'vim のキーに切り替え、戻す']);

/** Whatever a step has left sounding. */
async function silence(root: HTMLElement): Promise<void> {
  for (const button of root.querySelectorAll<HTMLButtonElement>('header button')) if (button.textContent!.includes('全て止める')) button.click();
  await until('音が止まりません', () => loudness() === 0, 2000).catch(() => {});
}

/** The example anew, in the place of what a step has typed: a question about that would stop the steps after it. */
async function discard(app: App, root: HTMLElement): Promise<void> {
  if (!app.unsaved) return;
  const ask = globalThis.confirm;
  const echo = () => root.querySelector('.window[aria-label="echo.echo"] .cm-instance');
  const was = echo();
  try {
    globalThis.confirm = () => true;
    for (const button of root.querySelectorAll<HTMLButtonElement>('header button')) if (button.textContent === '見本を開く') button.click();
    // Its windows come after the project. Who opens another one before that would find these over its own.
    await until('見本が開きません', () => !app.unsaved && echo() !== null && echo() !== was, 5000).catch(() => {});
  } finally {
    globalThis.confirm = ask;
  }
}

/** The song may be open from the step before, so what is waited for is another window. */
async function openSong(root: HTMLElement): Promise<void> {
  const code = () => root.querySelector('.window[aria-label="song.song"] .cm-instance');
  const was = code();
  for (const button of root.querySelectorAll<HTMLButtonElement>('header button')) if (button.textContent === '曲の見本') button.click();
  await until('曲が開きません', () => code() !== null && code() !== was);
}

/** What there is to see when a step fails, for who reads the result elsewhere. */
function stateOf(root: HTMLElement): string {
  const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].map((e) => (e.textContent ?? '').trim());
  const values = all('.window.front .line-value');
  const places = all('.window.front .whose select:not([hidden]) option, .window.front .whose span:not(:empty)');
  return [
    `手前は ${root.querySelector('.window.front')?.getAttribute('aria-label') ?? 'なし'}`,
    `鳴っている flow ${root.querySelectorAll('.play.on').length} つ、音の大きさ ${loudness().toFixed(3)}、${context ? `${context.sampleRate} Hz` : '音の出口はまだ無い'}`,
    all('.errors h2')[0],
    `時間は ${root.querySelector('.song-place')?.textContent}、${root.querySelector('.transport .go.on') ? '再生中' : '止まっている'}`,
    values.length > 0 && `行の値 ${values.length} 個、うち読めた物 ${values.filter((v) => v !== '' && !v.endsWith('–')).length} 個（${values.slice(0, 24).join('、')}）`,
    places.length > 0 && `値の所 ${places.join('／')}`,
  ].filter(Boolean).join('。');
}

export function offer(app: App, root: HTMLElement): void {
  /** `?check=ミキサー`: only the steps with these words. */
  const only = new RegExp(new URLSearchParams(location.search).get('check') ?? '');
  const lines: string[] = [];
  // It scrolls in itself, so that the window stays in the page however long the list gets.
  const list = h('pre', { style: 'user-select: text; margin: 8px 0 0; white-space: pre-wrap; overflow: auto; min-height: 0' });
  const copy = h('button', { hidden: true, onclick: () => void navigator.clipboard.writeText(list.textContent ?? '') }, '結果をコピー');
  const start = h('button', {
    class: 'play',
    onclick: async () => {
      // The steps open other projects and type in them.
      if (app.unsaved) return put(list, '保存していない変更があります。先に保存してから始めてください');
      start.disabled = true;
      let failed = 0;
      const switches = [...root.querySelectorAll<HTMLInputElement>('.over input, .vim input')].map((box) => [box, box.checked] as const);
      const restore = () => { for (const [box, was] of switches) if (box.checked !== was) box.click(); };
      // The steps look at all that is laid over the code, and type as an editor without a mode is typed in.
      for (const [box] of switches) if (box.checked !== (box.closest('.vim') === null)) box.click();
      try {
        for (const [name, step] of steps(app, root).filter(([words]) => only.test(words))) {
          try {
            lines.push(`○ ${name}: ${await step()}`);
          } catch (e) {
            failed++;
            lines.push(`× ${name}: ${e instanceof Error ? e.message : String(e)}\n    その時: ${stateOf(root)}`);
          }
          // What a failed step has left would trouble the ones after it.
          if (failed > 0 && !PLAYS_ON.has(name)) {
            await silence(root);
            await discard(app, root);
          }
          put(list, lines.join('\n'));
          list.scrollTop = list.scrollHeight;
        }
      } finally {
        await silence(root);
        await discard(app, root);
        restore();
      }
      lines.push(failed ? `${failed} 個が通りませんでした` : '全て通りました', navigator.userAgent);
      put(list, lines.join('\n'));
      list.scrollTop = list.scrollHeight;
      copy.hidden = false;
    },
  }, '確かめを始める');
  const dialog = h('dialog', { open: true, style: 'display: flex; flex-direction: column; box-sizing: border-box; max-height: calc(100dvh - 32px); position: fixed; inset: auto 16px 16px auto; margin: 0; max-width: 560px; z-index: 9; border: 1px solid; border-radius: 8px; background: var(--panel); color: inherit' },
    h('p', {}, '通しの確かめ。声のような音が 5 秒ほど、その後に 3 つの音が重なって 1 秒ほど、その後にもう一度 3 秒ほど、鍵盤の音が一つ、高い音が 5 秒ほど、もう一度鍵盤の音、声のような音が 9 秒ほど、短い曲が 15 秒ほど、同じ高さの短い音が 4 回、最後に小さな音が 3 秒ほどと、プツプツという音が 1 秒ほど、低い音が 3 秒ほど、高い「ピー」という音が 2 秒ほどと、最後にもう一度、だんだん大きくなる高い音が 1 秒ほど鳴ります。マイクと MIDI の機器は使いません。終わるまで、このタブを前に出しておいてください。'),
    h('div', { style: 'flex: none; display: flex; gap: 8px' }, start, copy, h('button', { onclick: () => dialog.remove() }, '閉じる')), list);
  document.body.append(dialog);
}

/** A flow in which every box reads the one before it and one farther up. */
export function manyBoxes(count: number): Record<string, string> {
  const lines = Array.from({ length: count }, (_, i) =>
    `  let b${i + 1} = part~(${i === 0 ? 'x' : `b${i}`}${i > 6 ? ` + 0.1 * b${i - (i * 7) % 6}` : ''}, ${100 + i}.0)`);
  return {
    'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
    'parts.onsa': 'pub flow part(\n  x: F32 at sample,\n  @param(min: 20.0, max: 9000.0, default: 500.0)\n  f: F32 at param,\n) -> F32 at sample {\n  let y = prev~(^y) + (f / sample_rate()) * (x - prev~(^y))\n  y\n}\n',
    'main.onsa': `use parts.part\n\npub flow many(x: F32 at sample) -> F32 at sample {\n${lines.join('\n')}\n  b${count}\n}\n`,
  };
}

const MANIFEST_TEXT = '[package]\nname = "p"\nedition = "2026"\n';
export const THROUGH = { 'onsa.toml': MANIFEST_TEXT, 'main.onsa': '@export\npub flow through(x: F32 at sample) -> F32 at sample {\n  x\n}\n' };
/** As long as a key is down, it says 0.3: the sound begins at the very sample. */
export const GATE = {
  'onsa.toml': MANIFEST_TEXT,
  'main.onsa': 'use std.midi\n\n@export\npub flow gate(m: midi.Message at event) -> F32 at sample {\n  let held = next(prev~(^held), m)\n  held at sample\n}\n\nrt fn next(was: F32, m: midi.Message) -> F32 {\n  if midi.is_note_on(m) {\n    0.3\n  } else if midi.is_note_off(m) {\n    0.0\n  } else {\n    was\n  }\n}\n',
};

/** 1 kHz, half as high as it may go. */
export const SINE = {
  'onsa.toml': MANIFEST_TEXT,
  'main.onsa': 'use std.math.{floor, sin}\n\n@export\npub flow sine() -> F32 at sample {\n  let x = prev~(^phase) + 1000.0 / sample_rate()\n  let phase = x - floor(x)\n  0.5 * sin(2.0 * F32.PI * phase)\n}\n',
};

/** Ten seconds in one value, which nothing has to copy, and a short line whose old value is read after the new one was written, which has to be copied. */
export const TAPE = {
  'onsa.toml': MANIFEST_TEXT,
  'main.onsa': `use std.math.{floor, sin}

rt fn record[const N: U32](old: [F32; N], at_: U32, x: F32) -> [F32; N] {
  var next = old
  next[at_ % N] = x
  next
}

rt fn read[const N: U32](from: [F32; N], at_: U32) -> F32 { from[at_ % N] }

@export
pub flow long() -> F32 at sample {
  let turn = prev~(^phase) + 440.0 / sample_rate()
  let phase = turn - floor(turn)
  let x = 0.4 * sin(2.0 * F32.PI * phase)
  let w: U32 = prev~(^w) +% 1
  let tape: [F32; 480000] = record(prev~(^tape), w, x)
  let old: [F32; 4000] = prev~(^line)
  let line = record(old, w, x)
  read(tape, w) + 0.001 * read(line, w) * read(old, w)
}
`,
};

/** The part gets louder, by 0.2 in a second of its own: only while the branch is chosen (onsalang S-1546). */
export const BRANCH = {
  'onsa.toml': MANIFEST_TEXT,
  'main.onsa': `use std.math.{floor, sin}

flow rising() -> F32 at sample {
  let turn = prev~(^phase) + 880.0 / sample_rate()
  let phase = turn - floor(turn)
  let level = prev~(^level) + 0.2 / sample_rate()
  level * sin(2.0 * F32.PI * phase)
}

@export
pub flow branch(@param(default: true) on: Bool at param) -> F32 at sample {
  if on { rising~() } else { 0.0 }
}
`,
};

function steps(app: App, root: HTMLElement): [string, () => Promise<string>][] {
  const front = (selector: string) => root.querySelector<HTMLElement>(`.window.front ${selector}`.trim());
  const at = (label: string) => find(`.window[aria-label="${label}"]`);
  const find = (selector: string, words = '') => {
    // In the window in front when it has one.
    const found = [...(front('')?.querySelectorAll<HTMLElement>(selector) ?? []), ...root.querySelectorAll<HTMLElement>(selector)]
      .find((e) => (e.textContent ?? '').includes(words));
    if (!found) throw new Error(`画面に ${selector}「${words}」がありません`);
    return found;
  };
  const drag = (handle: HTMLElement, x: number, y: number) => {
    const hand = (type: string, clientX: number, clientY: number) =>
      handle.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
    hand('pointerdown', 0, 0);
    hand('pointermove', x, y);
    hand('pointerup', x, y);
  };
  const ms = (n: number) => `${n.toFixed(0)} ms`;
  const most = async (time: number) => {
    let [peak, silent] = [0, false];
    for (const end = performance.now() + time; performance.now() < end; await pause(2)) {
      peak = Math.max(peak, loudness());
      silent ||= loudness() < 0.01;
    }
    return { peak, silent };
  };
  /** How much of its height a line has gone through. */
  const inked = (canvas: HTMLCanvasElement) => {
    if (canvas.width === 0 || canvas.height === 0) return 0;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const rows = new Set<number>();
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) rows.add(Math.floor(i / 4 / canvas.width));
    return rows.size / canvas.height;
  };
  /** Milliseconds from a frame of the screen to the next: the one in the middle, and the longest. */
  const frames = async (): Promise<[string, string]> => {
    const all: number[] = [];
    let last = performance.now();
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      all.push(now - last);
      last = now;
    }
    all.sort((a, b) => a - b);
    return [all[30]!.toFixed(1), all[59]!.toFixed(1)];
  };
  const times = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? 'ブラウザが値を返さず不明' : `${b - a} 回`);
  /** The example from its beginning, with the code of voice in front. */
  const reopen = async () => {
    const old = root.querySelector('.window[aria-label="echo.echo"]');
    find('header button', '見本').click();
    await until('見本が開きません', () => ![null, old].includes(root.querySelector('.window[aria-label="echo.echo"]')));
    find('.sidebar button', 'voice').click();
    await until('コードが出ません', () => front('.cm-instance') !== null && front('.cm-speed, .cm-line') !== null);
  };
  /** Rests with the mouse on a number of the code in front, until its knob is there. */
  const touch = async (words: string) => {
    const number = find('.window.front .cm-number', words);
    number.scrollIntoView({ block: 'center' });
    await pause(100);
    const { left, top, width, height } = number.getBoundingClientRect();
    number.dispatchEvent(new MouseEvent('mousemove', { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, cancelable: true }));
    const shown = await until('つまみが出ません', () => root.querySelector('.cm-knob .dial') !== null);
    return { shown, dial: find('.cm-knob .dial') };
  };
  const holding = (dial: HTMLElement) => (type: string, clientY: number) =>
    dial.dispatchEvent(new PointerEvent(type, { clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
  const waited = (time: number) => {
    const { took, wait } = app.checkTimes;
    return `打ってから ${ms(time)}。うち待ち時間が ${ms(wait)}、検査が ${ms(took)}`;
  };
  return [
    ['コンパイラが Worker で動く', async () => {
      await until('版の字が出ません', () => /^onsa \d/.test(find('.version').textContent ?? ''), 30_000);
      return find('.version').textContent!;
    }],
    ['見本を開き、voice を選ぶ', async () => {
      find('header button', '見本').click();
      const time = await until('flow が並びません', () => root.querySelector('.window') !== null);
      find('.sidebar button', 'voice').click();
      await until('コードが出ません', () => front('.cm-line .cm-keyword') !== null);
      return `一覧まで ${ms(time)}`;
    }],
    ['鳴らす', async () => {
      find('.play').click();
      const time = await until('音が出ません', () => loudness() > 0.01);
      // The latency of the output is known only after the device has played for a while.
      await pause(1000);
      const { sampleRate, baseLatency, outputLatency } = context!;
      const out = outputLatency > 0 ? ms(1000 * outputLatency) : 'ブラウザが値を返さず不明';
      return `押してから音の計算まで ${ms(time)}。${sampleRate} Hz、ブラウザの中の遅れ ${ms(1000 * baseLatency)}、出口の遅れ ${out}`;
    }],
    ['つまみを回す', async () => {
      find('[role=tab]', 'GUI').click();
      await until('つまみが出ません', () => front('.knob') !== null);
      const gain = find('.knob[data-id=gain] .dial');
      gain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
      // The flow smooths the gain itself, so this is the way down and not only the delay.
      const down = await until('音が下がりません', () => loudness() < 0.001);
      gain.dispatchEvent(new MouseEvent('dblclick'));
      const up = await until('音が戻りません', () => loudness() > 0.01);
      return `音が変わり始めるまで ${ms(up)}（消えるまでは flow の中の平滑を含めて ${ms(down)}）`;
    }],
    ['面を行き来しても鳴り続ける', async () => {
      let quiet = 0;
      for (let i = 0; i < 10; i++) {
        find('[role=tab]', i % 2 ? 'GUI' : 'コード').click();
        await pause(50);
        if (loudness() < 0.001) quiet++;
      }
      if (quiet) throw new Error(`${quiet} 回、音がありませんでした`);
      return '10 回';
    }],
    ['書き間違いが見え、前の音が続く', async () => {
      const editor = find('.window.front .cm-content');
      find('[role=tab]', 'コード').click();
      editor.focus();
      getSelection()!.selectAllChildren(find('.window.front .cm-line'));
      getSelection()!.collapseToStart();
      await pause(50);
      document.execCommand('insertText', false, 'x ');
      const time = await until('誤りが出ません', () => /誤り \d/.test(find('.errors h2').textContent ?? ''));
      if (loudness() < 0.001) throw new Error('音が止まりました');
      if (!front('.cm-error')) throw new Error('下線がありません');
      return waited(time);
    }],
    ['直すと誤りが消える', async () => {
      for (let i = 0; i < 2; i++) {
        document.execCommand('delete');
        await pause(50);
      }
      const time = await until('誤りが消えません', () => find('.errors h2').textContent === '誤りはありません');
      return waited(time);
    }],
    ['続きの候補が出て、Tab で入る', async () => {
      const editor = find('.window.front .cm-content');
      // Not what the page shows: the values of the lines move in it.
      const before = app.source('voice.onsa');
      for (const c of 'use std.dsp.db') {
        document.execCommand('insertText', false, c);
        await pause(5);
      }
      await until('候補が出ません', () => root.querySelector('.cm-choices') !== null);
      const { width, height } = find('.cm-choices').getBoundingClientRect();
      if (width < 50 || height < 20) throw new Error(`候補の大きさが ${width} × ${height} です`);
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      if (!editor.textContent!.includes('use std.dsp.db_to_amp')) throw new Error('入りませんでした');
      for (let i = 0; i < 'use std.dsp.db_to_amp'.length; i++) document.execCommand('delete');
      await pause(50);
      if (app.source('voice.onsa') !== before) throw new Error('消しても元に戻りません');
      return `${width.toFixed(0)} × ${height.toFixed(0)}`;
    }],
    ['vim のキーに切り替え、戻す', async () => {
      const box = find('.vim input') as HTMLInputElement;
      const was = box.checked;
      const turn = async (on: boolean) => {
        if (box.checked !== on) box.click();
        await until('切り替わりません', () => (front('.cm-vim-panel') !== null) === on);
        await pause(50);
      };
      await turn(false);
      const from = performance.now();
      await turn(true);
      const loaded = performance.now() - from - 50;
      const editor = find('.window.front .cm-content');
      // Of the code alone: what stands beside the lines moves with the sound.
      const text = () => app.source('voice.onsa');
      const before = text();
      const press = async (key: string) => {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'Escape' ? 27 : 0, bubbles: true, cancelable: true }));
        await pause(50);
        if (document.activeElement !== editor) throw new Error(`${key} の後で、編集の画面がキーを失いました`);
      };
      try {
        editor.focus();
        await press('Escape');
        document.execCommand('insertText', false, 'x');
        if (text() !== before) throw new Error('命令の間に、字が入りました');
        await press('i');
        document.execCommand('insertText', false, '音');
        await pause(50);
        if (text() === before) throw new Error('i の後で、字が入りません');
        await press('Escape');
        await press('u');
        if (text() !== before) throw new Error('u で戻りません');
      } finally {
        await turn(was);
      }
      return `読み込みと切り替えに ${ms(loaded)}`;
    }],
    ['止める', async () => {
      find('.play').click();
      return `無音まで ${ms(await until('音が止まりません', () => loudness() === 0))}`;
    }],
    ['フォルダに書き、ほかのエディタの変更を読む', async () => {
      // The browser's own store has folders of the same kind as those of the disk, and asks nothing.
      const store = await navigator.storage.getDirectory();
      const name = 'onsa-kobo-check';
      await store.removeEntry(name, { recursive: true }).catch(() => {});
      const folder = new PageFolder(await store.getDirectoryHandle(name, { create: true }));
      try {
        await folder.write('onsa.toml', '[package]\n');
        await folder.write('sub/a.onsa', '// 音\n');
        await folder.write('target/x.onsa', '');
        const project = await Project.open(folder);
        if (project.paths.join() !== 'onsa.toml,sub/a.onsa') throw new Error(`読めた物: ${project.paths.join()}`);
        project.edit('sub/a.onsa', '// 音 1\n');
        await project.save();
        if ((await folder.read('sub/a.onsa')).text !== '// 音 1\n') throw new Error('書いた物と読んだ物が違います');
        await pause(20);
        await folder.write('sub/a.onsa', '// ほか\n');
        project.edit('sub/a.onsa', '// 画面\n');
        if ((await project.save()).join() !== 'sub/a.onsa') throw new Error('両方の変更に気付きませんでした');
        await project.create('new/b.onsa');
        await project.rename('new/b.onsa', 'c.onsa');
        await project.remove('c.onsa');
        const left = [...(await folder.list()).keys()].sort().join();
        if (left !== 'onsa.toml,sub/a.onsa') throw new Error(`作って消した後に残った物: ${left}`);
      } finally {
        await store.removeEntry(name, { recursive: true });
      }
      return 'ブラウザの中のフォルダで';
    }],
    ['3 つの flow を同時に鳴らす', async () => {
      find('.play').click();
      for (const [name, kind] of [['saw', 'constant'], ['echo', 'noise']] as const) {
        find('.sidebar button', name).click();
        find('[role=tab]', 'GUI').click();
        await until(`${name} の入れる音が出ません`, () => front('.input select') !== null);
        const [choice, level] = [find('.input select') as HTMLSelectElement, find('.input input') as HTMLInputElement];
        level.value = '220';
        choice.value = kind;
        choice.dispatchEvent(new Event('change'));
        find('.play').click();
      }
      const playing = () => root.querySelectorAll('.play.on').length;
      await until('3 つが鳴りません', () => playing() === 3);
      await pause(1000);
      if (playing() !== 3 || loudness() < 0.01) throw new Error(`鳴っているのは ${playing()} つです`);
      find('header button', '全て止める').click();
      const time = await until('音が止まりません', () => loudness() === 0);
      return `全て止めて無音まで ${ms(time)}`;
    }],
    ['ウィンドウが、格子に並んで一画面に収まる', async () => {
      const stage = find('.stage').getBoundingClientRect();
      const all = () => [...root.querySelectorAll<HTMLElement>('.window')].map((w) => w.getBoundingClientRect());
      const rects = all();
      for (const [i, a] of rects.entries()) {
        if (a.left < stage.left || a.top < stage.top || a.right > stage.right || a.bottom > stage.bottom) throw new Error(`${i + 1} 枚目がはみ出しています`);
        if (rects.some((b, k) => k < i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)) throw new Error(`${i + 1} 枚目が重なっています`);
      }
      const line = find('.divider.upright');
      const { left, width } = line.getBoundingClientRect();
      if (document.elementsFromPoint(left + width / 2, stage.top + 20).find((e) => !e.closest('dialog')) !== line) throw new Error('間の線に手が届きません');
      drag(line, 40, 0);
      const moved = line.getBoundingClientRect().left - left;
      if (Math.abs(moved - 40) > 1) throw new Error(`線が 40 px でなく ${moved.toFixed(1)} px 動きました`);
      const wide = Math.max(...all().map((r) => r.width));
      return `${rects.length} 枚。一番広い物は ${wide.toFixed(0)} px`;
    }],
    ['上下に並べたウィンドウの、下のメニューに手が届く', async () => {
      // The one in front is taken, and is in front after it, for the step that comes next.
      const below = front('')!;
      const above = [...root.querySelectorAll<HTMLElement>('.window')].find((w) => w !== below)!;
      const [bar, over] = [below.querySelector<HTMLElement>('.bar')!, above.getBoundingClientRect()];
      const from = bar.getBoundingClientRect();
      // `drag` starts at 0, 0, and a window is let go where the hand is.
      const hand = (type: string, clientX: number, clientY: number) =>
        bar.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
      const to = [over.left + over.width / 2, over.top + over.height * 0.9] as const;
      hand('pointerdown', from.left + 20, from.top + 4);
      hand('pointermove', ...to);
      hand('pointerup', ...to);
      const [top, under] = [above.getBoundingClientRect(), below.getBoundingClientRect()];
      if (Math.abs(under.left - top.left) > 1 || under.top < top.bottom) throw new Error('上下に並びません');
      const line = [...root.querySelectorAll<HTMLElement>('.divider.flat')].find((d) => Math.abs(d.getBoundingClientRect().left - top.left) < 4);
      if (!line) throw new Error('上下の間に線がありません');
      const thick = () => line.getBoundingClientRect().height;
      const was = thick();
      if (was > 8) throw new Error(`間の線が ${was.toFixed(0)} px に広がっています`);
      drag(line, 0, -30);
      if (thick() !== was) throw new Error(`動かすと、線が ${thick().toFixed(0)} px になります`);
      const hits = (e: Element) => {
        const { left, top, width, height } = e.getBoundingClientRect();
        const met = document.elementsFromPoint(left + width / 2, top + height / 2).find((o) => !o.closest('dialog'));
        return met !== undefined && e.contains(met);
      };
      for (const e of [below.querySelector('.bar')!, ...below.querySelectorAll('.bar button, .bar [role=tab], .bar select')]) {
        if (e.getBoundingClientRect().width > 0 && !hits(e)) throw new Error(`「${e.getAttribute('aria-label') ?? e.textContent}」に手が届きません`);
      }
      return `間の線は ${was.toFixed(0)} px`;
    }],
    ['好きな場所に置いたウィンドウを動かし、大きさを変える', async () => {
      find('header .tiled').click();
      const window = at('echo.echo');
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = window;
      drag(find('.window.front .bar'), 30, 20);
      drag(find('.window.front > .corner'), -40, -50);
      const now = [window.offsetLeft, window.offsetTop, window.offsetWidth, window.offsetHeight].join();
      if (now !== [x + 30, y + 20, width - 40, height - 50].join()) throw new Error(`${[x, y, width, height].join()} が ${now} になりました`);
      const { left, top } = window.getBoundingClientRect();
      if (!window.contains(document.elementFromPoint(left + 40, top + 60))) throw new Error('前に出ていません');
      find('.window.front [aria-label^="広げる"]').click();
      const stage = find('.stage');
      if (window.offsetWidth < stage.clientWidth || window.offsetHeight < stage.clientHeight) throw new Error('広がりません');
      find('.window.front [aria-label^="広げる"]').click();
      if (window.offsetWidth !== width - 40) throw new Error('広げた後、元の大きさに戻りません');
      return `${root.querySelectorAll('.window').length} 枚`;
    }],
    ['置いた場所を保存し、開き直すと同じ所に出る', async () => {
      const store = await navigator.storage.getDirectory();
      const name = 'onsa-kobo-check-places';
      await store.removeEntry(name, { recursive: true }).catch(() => {});
      const folder = new PageFolder(await store.getDirectoryHandle(name, { create: true }));
      const places = () => [...root.querySelectorAll<HTMLElement>('.window')]
        .map((w) => [w.getAttribute('aria-label'), w.offsetLeft, w.offsetTop, w.offsetWidth, w.offsetHeight].join()).sort().join(' / ');
      try {
        await folder.write('onsa.toml', '[package]\nname = "p"\nedition = "2026"\n');
        await folder.write('a.onsa', '@export\npub flow a(x: F32 at sample) -> F32 at sample {\n  x\n}\n\npub flow b(x: F32 at sample) -> F32 at sample {\n  x\n}\n');
        await folder.write(LAYOUT, '{ "version": 1, "free": true, "windows": [{ "flow": "a.a", "x": 20, "y": 30, "width": 400, "height": 300, "face": "gui" }] }');
        await app.open(folder);
        if (places() !== 'a.a,20,30,400,300') throw new Error(`書いた場所と違います: ${places()}`);
        find('.sidebar button', 'b').click();
        find('.sidebar button', 'a.onsa').click();
        const before = places();
        await app.save();
        await app.open(folder);
        if (places() !== before) throw new Error(`${before} が ${places()} になりました`);
        await folder.remove(LAYOUT);
        await app.open(folder);
        if (!root.querySelector('.window')) throw new Error('場所のファイルを消すと、開けません');
        return `${before.split(' / ').length} 枚`;
      } finally {
        await store.removeEntry(name, { recursive: true });
      }
    }],
    ['flow を C と WASM に書き出す', async () => {
      const store = await navigator.storage.getDirectory();
      const name = 'onsa-kobo-check-export';
      await store.removeEntry(name, { recursive: true }).catch(() => {});
      const folder = new PageFolder(await store.getDirectoryHandle(name, { create: true }));
      try {
        await folder.write('onsa.toml', '[package]\nname = "p"\nedition = "2026"\n');
        await folder.write('a.onsa', 'pub flow a(x: F32 at sample) -> F32 at sample {\n  x\n}\n');
        await app.open(folder);
        const from = performance.now();
        for (const form of formsOf('')) await app.export('a.a', form);
        const time = performance.now() - from;
        const { text } = await folder.read('target/kobo/a-a-c/p_p.h');
        if (!text.includes('p_a_process')) throw new Error('ヘッダに p_a_process がありません');
        const page = await folder.read('target/kobo/a-a-wasm/p_p.html');
        if ((await folder.list()).size !== 2) throw new Error('書き出した物が、プロジェクトのファイルに混ざりました');
        return `二つで ${ms(time)}。HTML は ${(page.text.length / 1000).toFixed(0)} KB`;
      } finally {
        await store.removeEntry(name, { recursive: true });
      }
    }],
    ['箱が 100 個ある図を描き、鳴らす', async () => {
      await app.open(new MemoryFolder('p', manyBoxes(100)));
      await until('flow が並びません', () => root.querySelector('.window') !== null);
      const from = performance.now();
      find('.window.front > .bar [role=tab]', '図').click();
      if (root.querySelectorAll('.box').length < 100) throw new Error(`箱が ${root.querySelectorAll('.box').length} 個です`);
      const made = performance.now() - from;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const shown = performance.now() - from;
      const head = find('.box[data-id=b50] .head');
      const start = performance.now();
      for (let i = 0; i < 30; i++) drag(head, i % 2 ? 9 : -9, 0);
      const moved = (performance.now() - start) / 60;
      const play = find('.window.front .play');
      play.click();
      const built = await until('音が出ません', () => play.classList.contains('on'), 30_000);
      play.click();
      find('.window.front > .bar [role=tab]', 'コード').click();
      if (shown > 3000) throw new Error(`描くのに ${ms(shown)} かかりました`);
      return `作るのに ${ms(made)}、画面に出るまで ${ms(shown)}、箱を動かす一回 ${moved.toFixed(1)} ms、押してから鳴るまで ${ms(built)}`;
    }],
    ['flow のつながりを図にする', async () => {
      find('header button', '見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="echo.echo"]') !== null);
      find('.sidebar button', 'voice').click();
      find('.window.front > .bar [role=tab]', '図').click();
      await until('箱が出ません', () => root.querySelector('.box') !== null);
      const box = (id: string) => find(`.box[data-id="${id}"]`);
      const boxes = [...root.querySelectorAll<HTMLElement>('.box')];
      for (const b of boxes) {
        const last = [...b.querySelectorAll('.head, .row')].at(-1)!;
        if (last.getBoundingClientRect().bottom > b.getBoundingClientRect().bottom + 1) throw new Error(`${b.dataset.id} の行が、箱からはみ出しています`);
      }
      // The ends of the wires are computed and not measured: they have to meet the boxes and rows of the style sheet.
      const off = () => {
        const wires = find('.wires');
        const origin = wires.getBoundingClientRect();
        // The diagram may be seen smaller than it is.
        const scale = origin.width / Number(wires.getAttribute('width'));
        const far = (id: string, side: 'left' | 'right', x: number, y: number) => {
          const heights = [...box(id).querySelectorAll('.head, .row')].map((e) => e.getBoundingClientRect()).map((r) => Math.abs((r.top + r.bottom) / 2 - origin.top - scale * y));
          return Math.max(Math.abs(box(id).getBoundingClientRect()[side] - origin.left - scale * x), Math.min(...heights));
        };
        return Math.max(...[...root.querySelectorAll<SVGElement>('.wire')].map((w) => {
          const at = w.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
          return Math.max(far(w.dataset.from!, 'right', at[0]!, at[1]!), far(w.dataset.to!, 'left', at.at(-2)!, at.at(-1)!));
        }));
      };
      const wires = root.querySelectorAll('.wire').length;
      if (boxes.length !== 8 || wires !== 8) throw new Error(`箱が ${boxes.length} 個、線が ${wires} 本です`);
      const { offsetLeft: x, offsetTop: y } = box('src');
      const scale = box('src').getBoundingClientRect().width / box('src').offsetWidth;
      drag(find('.box[data-id=src] .head'), 25 * scale, 40 * scale);
      if (box('src').offsetLeft !== x + 25 || box('src').offsetTop !== y + 40) throw new Error('箱が動きません');
      find('.box[data-id=src] button').click();
      await until('箱の中にコードが出ません', () => root.querySelector('.box[data-id=src] .cm-line .cm-keyword') !== null);
      if (box('src').offsetHeight < 200) throw new Error('箱が開いていません');
      const worst = off();
      if (worst > 2) throw new Error(`線の端が、箱から ${worst.toFixed(1)} px ずれています`);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `箱 ${boxes.length} 個、線 ${wires} 本、見える大きさ ${(100 * scale).toFixed(0)}%、線の端のずれ ${worst.toFixed(1)} px`;
    }],
    ['図から線を引くとコードが変わり、取り消すと戻る', async () => {
      find('.sidebar button', 'voice').click();
      const code = () => app.source('voice.onsa');
      const before = code();
      find('.window.front > .bar [role=tab]', '図').click();
      await until('箱が出ません', () => root.querySelector('.box') !== null);
      const dot = (id: string, side: string, port: number) => root.querySelectorAll<HTMLElement>(`.box[data-id="${id}"] .dot.${side}`)[port]!;
      const [from, to] = [dot('vowel_f1', 'out', 0), dot('f2', 'in', 2)];
      from.scrollIntoView({ block: 'center', inline: 'center' });
      const [a, b] = [from, to].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect];
      // This dialog itself may be over it.
      const met = document.elementsFromPoint(a.left + a.width / 2, a.top + a.height / 2).find((e) => !e.closest('dialog'));
      if (met !== from) throw new Error(`線を引く丸の上に、${met?.className ?? '何も無い所'} があります`);
      drag(from, b.left - a.left, b.top - a.top);
      const time = await until('線がコードに入りません', () => root.querySelector('.wire[data-from=vowel_f1][data-to=f2]') !== null);
      if (!code()?.includes('vowel_f2, vowel_f1)')) throw new Error('コードが違います');
      find('.diagram').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
      await until('取り消しで戻りません', () => code() === before && root.querySelector('.wire[data-from=vowel_f1][data-to=f2]') === null);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `放してから線が出るまで ${ms(time)}`;
    }],
    ['箱の中のつまみを回すと、切れずにすぐ聞こえる', async () => {
      find('.sidebar button', 'voice').click();
      const code = () => app.source('voice.onsa');
      const before = code();
      find('.window.front > .bar [role=tab]', '図').click();
      await until('箱が出ません', () => root.querySelector('.box[data-id=f1]') !== null);
      const play = find('.window.front .play');
      play.click();
      await until('音が出ません', () => loudness() > 0.3);
      await pause(300);
      const was = await most(100);
      find('.box[data-id=f1] button').click();
      await until('つまみが出ません', () => root.querySelector('.box[data-id=f1] .knob[data-id=".f1.bw"] input') !== null);
      const field = find('.box[data-id=f1] .knob[data-id=".f1.bw"] input') as HTMLInputElement;
      field.value = '8000';
      field.dispatchEvent(new Event('input'));
      const time = await until('音が変わりません', () => loudness() > 1.2 * was.peak);
      if (code() !== before) throw new Error('放す前に、コードが変わりました');
      field.dispatchEvent(new Event('change'));
      await until('コードに数が入りません', () => code()!.includes('resonator~(src, vowel_f1, 8000.0)'));
      const now = await most(1500);
      if (was.silent || now.silent) throw new Error('音が途切れました');
      if (now.peak < 1.2 * was.peak) throw new Error('コードに入った後、音が戻りました');
      find('.diagram').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
      await until('取り消しで戻りません', () => code() === before && field.value === '80');
      play.click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `回してから音が変わるまで ${ms(time)}`;
    }],
    ['保存していない変更が残っていない', async () => {
      if (app.unsaved) throw new Error('残っています');
      return 'はい';
    }],
    ['親の flow を作り、子を入れて、図だけでつないで鳴らす', async () => {
      const folder = new MemoryFolder('p', Object.fromEntries(['onsa.toml', 'parts.onsa', 'keys.onsa', 'echo.onsa'].map((path) => [path, app.source(path)!])));
      await app.open(folder);
      const ask = globalThis.prompt;
      const from = performance.now();
      try {
        globalThis.prompt = () => 'patch';
        find('.sidebar [aria-label="新しい flow"]').click();
      } finally {
        globalThis.prompt = ask;
      }
      const parent = '.window[aria-label="patch.patch"]';
      const wired = (a: string, b: string) => root.querySelector(`${parent} .wire[data-from=${a}][data-to=${b}]`) !== null;
      await until('新しい flow の図が出ません', () => root.querySelector(`${parent} .box.output`) !== null);
      for (const [flow, id] of [['keys.keys', 'keys1'], ['echo.echo', 'echo1']] as const) {
        const choice = find(`${parent} .tools select`) as HTMLSelectElement;
        choice.value = `${flow}~`;
        choice.dispatchEvent(new Event('change'));
        await until(`${flow} の箱が入りません`, () => root.querySelector(`${parent} .box[data-id=${id}]`) !== null);
      }
      if (!wired('m', 'keys1')) throw new Error('鍵盤の線が、親から子に付いていません');
      for (const [a, b] of [['keys1', 'echo1'], ['echo1', '_out']] as const) {
        const [out, into] = [find(`${parent} .box[data-id=${a}] .dot.out`), find(`${parent} .box[data-id=${b}] .dot.in`)];
        const [p, q] = [out.getBoundingClientRect(), into.getBoundingClientRect()];
        drag(out, q.left - p.left, q.top - p.top);
        await until(`${a} から ${b} への線が入りません`, () => wired(a, b));
      }
      const made = performance.now() - from;
      find('.window.front .play').click();
      await until('音が出ません', () => find('.window.front .play').classList.contains('on'));
      find('.window.front > .bar [role=tab]', 'GUI').click();
      const press = (type: string) => find('.window.front .gui-face').dispatchEvent(new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
      // A key that is held when the sound is changed for a newer one is not heard in that one.
      await pause(300);
      press('keydown');
      const heard = await until('鍵盤を押しても、親が鳴りません', () => loudness() > 0.01);
      press('keyup');
      find('.window.front .play').click();
      find('.sidebar button', 'keys').click();
      const child = find('.window[aria-label="keys.keys"]');
      if (!child.querySelector('.parents')?.textContent?.includes('patch')) throw new Error('子のウィンドウに、親の名前がありません');
      await app.save();
      return `作り終わるまで ${ms(made)}、鍵盤を押してから ${ms(heard)}`;
    }],
    ['つながない線は消え、入力を図で足して消せる', async () => {
      find('.sidebar button', 'patch').click();
      find('.window.front > .bar [role=tab]', '図').click();
      const before = app.source('patch.onsa');
      drag(find('.window.front .box[data-id=m] .dot.out'), 0, -300);
      if (root.querySelector('.loose')) throw new Error('放した線が残っています');
      if (app.source('patch.onsa') !== before) throw new Error('放した線で、コードが変わりました');
      const kinds = find('.window.front .tools [aria-label="入力を足す"]') as HTMLSelectElement;
      kinds.value = 'knob';
      kinds.dispatchEvent(new Event('change'));
      const made = await until('入力の箱が出ません', () => root.querySelector('.window.front .box[data-id=knob] input.ask') !== null);
      find('.window.front input.ask').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      find('.window.front .actions button', '消す').click();
      await until('入力が消えません', () => root.querySelector('.window.front .box[data-id=knob]') === null);
      if (app.source('patch.onsa') !== before) throw new Error('消した後のコードが、足す前と違います');
      const { top, bottom } = document.querySelector('dialog')?.getBoundingClientRect() ?? { top: 0, bottom: 0 };
      if (top < 0 || bottom > innerHeight) throw new Error('この窓が、画面からはみ出しています');
      await app.save();
      return `足してから箱が出るまで ${ms(made)}`;
    }],
    ['鳴らしたままコードを直すと、途切れず、プチッとも鳴らずに変わる', async () => {
      const song = (level: string, hz = '1000.0', more = '') => `use std.math.{floor, sin}

pub flow tone(hz: F32 at sample) -> F32 at sample {
  let p = prev~(^q)
  let q = p + hz / sample_rate() - floor(p + hz / sample_rate())
  sin(2.0 * F32.PI * p)
}

@export
pub flow song() -> F32 at sample {
${more}  let osc = tone~(${hz} * 1.0)
  (${level} * 1.0) * osc
}
`;
      const folder = new MemoryFolder('p', { 'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n', 'main.onsa': song('0.2') });
      await app.open(folder);
      find('.play').click();
      await until('音が出ません', () => loudness() > 0.15);
      // Until the beginning is off the tape.
      await pause(1000);
      const samples = new Float32Array(tape!.fftSize);
      let [rough, silent] = [0, 0];
      const hear = () => {
        tape!.getFloatTimeDomainData(samples);
        let still = 0;
        for (let i = 3; i < samples.length; i++) {
          // Next to nothing in a sine, and three times a step in it.
          rough = Math.max(rough, Math.abs(samples[i]! - 3 * samples[i - 1]! + 3 * samples[i - 2]! - samples[i - 3]!));
          still = Math.abs(samples[i]!) < 1e-6 ? still + 1 : 0;
          silent = Math.max(silent, still);
        }
      };
      const before = late();
      const more = '  let more = tone~(300.0)\n  let _ = more\n';
      const texts: [string, (() => boolean)?][] = [
        [song('0.4'), () => loudness() > 0.35], [song('0.4', '1000.0', more)], [song('0.4', '1300.0', more)], [song('0.2', '1300.0'), () => loudness() < 0.25],
        [song('0.4', '1000.0', more), () => loudness() > 0.35], [song('0.2'), () => loudness() < 0.25],
      ];
      const times: number[] = [];
      for (const [text, heard] of texts) {
        // As another editor writes it. The save says that it is to be heard now.
        folder.files.set('main.onsa', text);
        await app.refresh();
        const from = performance.now();
        await app.save();
        if (heard) {
          await until('直した音になりません', heard);
          times.push(performance.now() - from);
        }
        for (let i = 0; i < 6; i++) {
          await pause(100);
          hear();
        }
      }
      const after = late();
      find('.play').click();
      await until('音が止まりません', () => loudness() === 0);
      if (silent > 8) throw new Error(`${silent} サンプルの間、音がありませんでした`);
      if (rough > 0.02) throw new Error(`音に段がありました（${rough.toFixed(3)}）`);
      const lost = before === undefined || after === undefined ? 'ブラウザが値を返さず不明' : `${after - before} 回`;
      return `${texts.length} 回直した。保存から音が変わるまで ${times.map((t) => t.toFixed(0)).join('、')} ms、段 ${rough.toFixed(4)}、音が間に合わなかったのは ${lost}`;
    }],
    ['鍵盤を押したまま部品を直しても、音が続く', async () => {
      find('header button', '見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="echo.echo"]') !== null);
      const folder = new MemoryFolder('p', Object.fromEntries(['onsa.toml', 'parts.onsa', 'keys.onsa'].map((path) => [path, app.source(path)!])));
      await app.open(folder);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      await until('鍵盤が出ません', () => front('.key') !== null);
      find('.play').click();
      await until('鳴りません', () => find('.play').classList.contains('on'));
      const press = (type: string) => find('.window.front .gui-face').dispatchEvent(new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
      press('keydown');
      await until('鍵盤を押しても鳴りません', () => loudness() > 0.05);
      const parts = folder.files.get('parts.onsa')!;
      folder.files.set('parts.onsa', parts.replace('2.0 * phase - 1.0', '1.2 * phase - 0.6'));
      await app.refresh();
      await app.save();
      let least = Infinity;
      for (const end = performance.now() + 1500; performance.now() < end; await pause(5)) least = Math.min(least, loudness());
      const down = front('.key.down') !== null;
      press('keyup');
      const gone = await until('鍵を離しても、音が消えません', () => loudness() < 0.001);
      find('.play').click();
      if (!down) throw new Error('直した時に、鍵が離れました');
      if (least < 0.005) throw new Error('音が途切れました');
      return `離してから消えるまで ${ms(gone)}`;
    }],
    ['名前に触れると型とクロックが出て、定義へ飛び、戻る', async () => {
      const old = root.querySelector('.window[aria-label="echo.echo"]');
      find('header button', '見本').click();
      await until('見本が開きません', () => ![null, old].includes(root.querySelector('.window[aria-label="echo.echo"]')));
      find('.sidebar button', 'voice').click();
      await until('コードが出ません', () => front('.cm-instance') !== null);
      const name = find('.window.front .cm-instance', 'saw~');
      name.scrollIntoView({ block: 'center' });
      await pause(100);
      const { left, top, height } = name.getBoundingClientRect();
      const mouse = (type: string, more: MouseEventInit = {}) =>
        name.dispatchEvent(new MouseEvent(type, { clientX: left + 6, clientY: top + height / 2, button: 0, bubbles: true, cancelable: true, ...more }));
      mouse('mousemove');
      const shown = await until('型が出ません', () => root.querySelector('.cm-look') !== null);
      const look = find('.cm-look');
      if (!look.textContent!.includes('f0: F32 at sample')) throw new Error(`出た字が違います: ${look.textContent}`);
      const { width, height: tall } = look.getBoundingClientRect();
      if (width < 80 || tall < 40) throw new Error(`出た窓の大きさが ${width} × ${tall} です`);
      const mac = /Mac/.test(navigator.platform);
      mouse('mousedown', { metaKey: mac, ctrlKey: !mac });
      const gone = await until('定義へ飛びません', () => find('.window.front').getAttribute('aria-label') === 'parts.onsa');
      await pause(50);
      if (getSelection()?.toString() !== 'saw') throw new Error(`選ばれた字が「${getSelection()?.toString()}」です`);
      find('.window.front .cm-content').dispatchEvent(new KeyboardEvent('keydown', mac
        ? { key: '-', code: 'Minus', ctrlKey: true, bubbles: true, cancelable: true } : { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
      await until('戻りません', () => find('.window.front').getAttribute('aria-label') === 'voice.voice');
      return `触れてから ${ms(shown)}（うち待ち時間 400 ms）、飛ぶのに ${ms(gone)}`;
    }],
    ['Ctrl+W でウィンドウを移り、vim の :q で閉じる', async () => {
      await reopen();
      for (const name of ['saw', 'echo']) find('.sidebar button', name).click();
      await until('三つ並びません', () => root.querySelectorAll('.window').length === 3);
      const name = () => front('')!.getAttribute('aria-label')!;
      const press = async (key: string, more: KeyboardEventInit = {}) => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, ...more }));
        await pause(50);
        if (!front('')!.contains(document.activeElement)) throw new Error(`${key} の後で、手前の ${name()} がキーを持っていません`);
      };
      const around = async () => {
        const seen: string[] = [];
        for (let i = 0; i < 3; i++) {
          await press('w', { ctrlKey: true });
          await press('w', { ctrlKey: true });
          seen.push(name());
        }
        return seen;
      };
      const from = name();
      find('.window.front > .bar [role=tab]', 'GUI').click();
      const seen = await around();
      if (new Set(seen).size !== 3 || seen[2] !== from) throw new Error(`一周しません: ${seen.join('、')}`);
      find('.window.front > .bar [role=tab]', 'コード').click();
      const box = find('.vim input') as HTMLInputElement;
      box.click();
      try {
        await until('vim に切り替わりません', () => root.querySelectorAll('.window .cm-vim-panel').length === 3);
        await pause(50);
        find('.window.front .cm-content').focus();
        const again = await around();
        if (again.join() !== seen.join()) throw new Error(`vim では一周しません: ${again.join('、')}`);
        await press(':');
        const field = find('.window.front .cm-vim-panel input') as HTMLInputElement;
        if (document.activeElement !== field) throw new Error(': の後で、打つ所が出ません');
        field.value = 'q';
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
        const gone = await until('閉じません', () => root.querySelectorAll('.window').length === 2);
        await pause(50);
        if (!front('')!.contains(document.activeElement)) throw new Error('閉じた後、隣のウィンドウがキーを持っていません');
        return `${seen.join('、')} と移り、閉じるまで ${ms(gone)}`;
      } finally {
        box.click();
      }
    }],
    ['行の速さの色が付き、字は動かない', async () => {
      await reopen();
      const box = find('.speed-colours input') as HTMLInputElement;
      const was = box.checked;
      if (!was) box.click();
      // Asked for anew each time: the editor may draw a line again.
      const word = () => find('.window.front .cm-instance', 'saw~');
      const line = () => word().closest('.cm-line')!;
      const letters = () => { const { left, top } = word().getBoundingClientRect(); return `${left}, ${top}`; };
      const before = letters();
      const image = () => getComputedStyle(line()).backgroundImage;
      if (!line().matches('.speed-sample') || image() === 'none') throw new Error('let src の行に色がありません');
      const kinds = new Set([...root.querySelectorAll('.window.front .cm-speed')].map((l) => getComputedStyle(l).backgroundImage));
      box.click();
      const off = image();
      box.click();
      if (!was) box.click();
      if (off !== 'none' && off !== '') throw new Error('切っても色が残ります');
      // None of what is laid over the code may move it, turned off or on.
      for (const one of root.querySelectorAll<HTMLInputElement>('.over input')) {
        for (const how of [one.checked ? '切る' : '入れる', one.checked ? '入れる' : '切る']) {
          one.click();
          await new Promise(requestAnimationFrame);
          if (letters() !== before) throw new Error(`「${one.parentElement!.textContent}」を${how}と、字が ${before} から ${letters()} に動きました`);
        }
      }
      return `${kinds.size} 色`;
    }],
    ['コードの数に触れるとつまみが出て、回すとすぐ聞こえる', async () => {
      await reopen();
      const code = () => app.source('voice.onsa');
      const before = code();
      const play = find('.window.front .play');
      play.click();
      await until('音が出ません', () => loudness() > 0.3);
      await pause(300);
      const was = await most(100);
      const after = () => find('.window.front .cm-number', '110.0').getBoundingClientRect().left;
      const place = after();
      const { shown, dial } = await touch('80.0');
      const { width, height, bottom } = find('.cm-knob').getBoundingClientRect();
      if (width < 60 || height < 40) throw new Error(`つまみの大きさが ${width} × ${height} です`);
      const line = find('.window.front .cm-turning').getBoundingClientRect();
      if (bottom > line.top + 2) throw new Error('つまみが、数の上に重なっています');
      if (after() !== place) throw new Error('字が動きました');
      const hand = holding(dial);
      hand('pointerdown', 0);
      hand('pointermove', -400);
      const time = await until('音が変わりません', () => loudness() > 1.2 * was.peak);
      const text = find('.window.front .cm-turning').textContent!;
      if (code() !== before) throw new Error('放す前に、コードが変わりました');
      hand('pointerup', -400);
      if (code() !== before!.replace('80.0', text)) throw new Error('放しても、コードに数が入りません');
      const now = await most(700);
      if (was.silent || now.silent) throw new Error('音が途切れました');
      const editor = find('.window.front .cm-content');
      if (document.activeElement !== editor) throw new Error('放した後、キーが編集の画面に戻りません');
      const mac = /Mac/.test(navigator.platform);
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
      await until('取り消しで戻りません', () => code() === before);
      play.click();
      await until('音が止まりません', () => loudness() === 0);
      return `触れてから ${ms(shown)}（うち待ち時間 300 ms）、回してから ${ms(time)}、80.0 が ${text} に`;
    }],
    ['キーだけでつまみを出し、回し、閉じる', async () => {
      await reopen();
      const code = () => app.source('voice.onsa');
      const before = code();
      const number = find('.window.front .cm-number', '80.0');
      const editor = find('.window.front .cm-content');
      editor.focus();
      getSelection()!.collapse(number.firstChild, 1);
      await pause(50);
      const mac = /Mac/.test(navigator.platform);
      const command = (key: string, code: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
      command('i', 'KeyI');
      const shown = await until('つまみが出ません', () => document.activeElement?.matches('.cm-knob .dial') === true);
      const seen: string[] = [];
      for (const key of ['k', 'l', 'j', 'h', 'l']) {
        for (const type of ['keydown', 'keyup']) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true }));
        seen.push(/vowel_f1, ([\d.]+)\)/.exec(code()!)![1]!);
      }
      if (seen.join() !== '82.0,102.0,100.0,80.0,100.0') throw new Error(`数が ${seen.join('、')} と動きました`);
      command('i', 'KeyI');
      if (root.querySelector('.cm-knob')) throw new Error('もう一度押しても、つまみが閉じません');
      if (document.activeElement !== editor) throw new Error('閉じた後、キーが編集の画面に戻りません');
      command('z', 'KeyZ');
      await until('一回の取り消しで戻りません', () => code() === before);
      return `押してから ${ms(shown)}、80.0 から ${seen.join('、')}`;
    }],
    ['部品の中の数も、鳴らしたまま回せる', async () => {
      await reopen();
      const play = find('.window.front .play');
      play.click();
      await until('音が出ません', () => loudness() > 0.3);
      await pause(300);
      const was = await most(100);
      const lost = late();
      find('.sidebar button', 'parts.onsa').click();
      await until('部品が開きません', () => front('')?.getAttribute('aria-label') === 'parts.onsa' && front('.cm-number') !== null);
      const code = app.source('parts.onsa');
      const { dial } = await touch('2.0');
      const hand = holding(dial);
      hand('pointerdown', 0);
      hand('pointermove', -70);
      const first = await until('音が変わりません', () => loudness() > 1.3 * was.peak);
      hand('pointermove', 0);
      const back = await until('音が戻りません', () => loudness() < 1.2 * was.peak);
      const now = await most(300);
      hand('pointerup', 0);
      if (was.silent || now.silent) throw new Error('音が途切れました');
      if (app.source('parts.onsa') !== code) throw new Error('元の数に戻して放したのに、コードが変わりました');
      play.click();
      await until('音が止まりません', () => loudness() === 0);
      const [a, b] = [lost, late()];
      return `始めの一回は ${ms(first)}（作り直しを含む）、その後は ${ms(back)}、音が間に合わなかったのは ${times(a, b)}`;
    }],
    ['出る音の大きさと波形が見える', async () => {
      await reopen();
      const box = find('.scopes input') as HTMLInputElement;
      const was = box.checked;
      if (!was) box.click();
      const play = find('.window.front .play');
      play.click();
      const bar = () => root.querySelector<HTMLElement>('.window.front .bars b');
      const shown = await until('大きさの棒が動きません', () => (bar()?.getBoundingClientRect().width ?? 0) > 20);
      await pause(200);
      const small = find('.window.front .cm-beside > .trace') as HTMLCanvasElement;
      if (inked(small) < 0.2) throw new Error('コードの横の波形が描かれていません');
      if (!small.closest('.cm-line')!.textContent!.includes('(f1 + f2)')) throw new Error('波形の行が違います');
      find('.window.front > .bar [role=tab]', 'GUI').click();
      await pause(200);
      if (inked(find('.window.front .outgoing .trace') as HTMLCanvasElement) < 0.2) throw new Error('GUI の面の波形が描かれていません');
      const [middle, longest] = await frames();
      play.click();
      await until('音が止まりません', () => loudness() === 0);
      if (bar()) throw new Error('止めても、大きさの棒が残っています');
      if (!was) box.click();
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `鳴らしてから棒が動くまで ${ms(shown)}、画面のコマの間隔は真ん中が ${middle} ms、一番長い物が ${longest} ms`;
    }],
    ['行ごとの値と波形が、字を動かさずに見える', async () => {
      await reopen();
      // All its lines, on a small screen too: the others are not read.
      find('.window.front [aria-label="広げる、戻す"]').click();
      await pause(100);
      const letters = () => [...root.querySelectorAll('.window.front .cm-instance, .window.front .cm-number')].map((e) => { const { left, top } = e.getBoundingClientRect(); return `${left} ${top}`; }).join('、');
      const place = letters();
      const play = find('.window.front .play');
      play.click();
      const values = () => [...root.querySelectorAll<HTMLElement>('.window.front .line-value')];
      const words = () => values().map((v) => v.textContent);
      const shown = await until('値が出ません', () => values().length === 7 && words().every((w) => w !== '' && w !== '–'));
      const lost = late();
      await pause(300);
      if (letters() !== place) throw new Error('値が出ると、字が動きます');
      if (words().slice(0, 4).join() !== '110,700,1220,0.5') throw new Error(`つまみの行の値が ${words().slice(0, 4).join('、')} です`);
      const lines = values().slice(4);
      if (lines.some((v) => inked(v.querySelector('canvas')!) < 0.5)) throw new Error('行の波形が描かれていません');
      const src = words()[4];
      const [middle, longest] = await frames();
      play.click();
      await until('止めても、値が残っています', () => values().length === 0);
      const [a, b] = [lost, late()];
      return `鳴らしてから ${ms(shown)}、src は ${src}、画面のコマの間隔は真ん中が ${middle} ms、一番長い物が ${longest} ms、音が間に合わなかったのは ${times(a, b)}`;
    }],
    ['部品の中の行は、どこの物かを選べる。波形の入り切りで音は途切れない', async () => {
      await reopen();
      const box = find('.scopes input') as HTMLInputElement;
      if (!box.checked) box.click();
      const play = find('.window.front .play');
      play.click();
      await until('音が出ません', () => loudness() > 0.3);
      find('.sidebar button', 'parts.onsa').click();
      await until('部品が開きません', () => front('')?.getAttribute('aria-label') === 'parts.onsa' && front('.line-value') !== null);
      find('.window.front [aria-label="広げる、戻す"]').click();
      // What the code gives to each of the two. The other values of a resonator are other ones at another sample rate.
      const fc = () => [...find('.window.front .cm-line', 'pub flow resonator').querySelectorAll('.line-value')].find((v) => v.querySelector('.label')?.textContent === 'fc')?.querySelector('.figures')?.textContent;
      const b1 = () => find('.window.front .cm-line', 'let b1 =').querySelector('.line-value')?.textContent;
      await until('f1 の値が出ません', () => fc() === '700' && /\d/.test(b1() ?? ''));
      const first = b1();
      const choice = root.querySelector<HTMLSelectElement>('.window.front .whose select:not([hidden])')!;
      choice.value = 'voice.voice|f2';
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      const chosen = await until('f2 の値になりません', () => fc() === '1220' && b1() !== first);
      const lost = late();
      const heard = most(1500);
      box.click();
      const gone = await until('切っても、値が残っています', () => root.querySelector('.line-value') === null);
      await pause(500);
      box.click();
      const back = await until('入れても、値が戻りません', () => fc() === '1220');
      if ((await heard).silent) throw new Error('音が途切れました');
      play.click();
      await until('音が止まりません', () => loudness() === 0);
      return `選んでから ${ms(chosen)}、切ってから ${ms(gone)}、入れてから ${ms(back)}、音が間に合わなかったのは ${times(lost, late())}`;
    }],
    ['「再生」で曲が鳴り始め、位置が音と同じ速さで進む', async () => {
      find('header button', '曲の見本').click();
      await until('曲が開きません', () => root.querySelector('.window[aria-label="song.song"]') !== null);
      await until('コードが出ません', () => front('.cm-instance') !== null);
      if (root.querySelector('header .sounding')!.getBoundingClientRect().height > 48) throw new Error('時間の帯が二段になっています');
      const from = performance.now();
      find('.transport .go').click();
      await until('音が出ません', () => loudness() > 0.05);
      const began = performance.now() - from;
      const beats = () => {
        const [bar, beat, part] = find('.song-place').textContent!.split('.').map(Number) as [number, number, number];
        return 4 * (bar - 1) + beat - 1 + (part - 1) / 4;
      };
      const step = async () => {
        const was = beats();
        await until('位置が進みません', () => beats() !== was, 2000);
        return [beats(), context!.currentTime] as const;
      };
      const [a, at] = await step();
      await pause(2000);
      const [b, to] = await step();
      const speed = 60 * (b - a) / (to - at);
      if (Math.abs(speed - 120) > 6) throw new Error(`一分に ${speed.toFixed(1)} 拍で進んでいます`);
      return `押してから音まで ${ms(began)}、位置は一分に ${speed.toFixed(1)} 拍（テンポは 120）`;
    }],
    ['くり返しと再生の間に直しても、音が続く', async () => {
      if (!root.querySelector('.window[aria-label="song.song"]')) {
        find('header button', '曲の見本').click();
        await until('コードが出ません', () => root.querySelector('.window[aria-label="song.song"] .cm-number') !== null);
      }
      const write = (label: string, value: string) => {
        const field = find(`.transport [aria-label="${label}"]`) as HTMLInputElement;
        field.value = value;
        field.dispatchEvent(new Event('change'));
      };
      write('くり返しの長さ（小節）', '1');
      write('テンポ', '174');
      const loop = find('.transport label', 'くり返し').querySelector('input')!;
      const go = find('.transport .go');
      if (!go.classList.contains('on')) {
        go.click();
        await until('音が出ません', () => loudness() > 0.05);
      }
      find('header button', '⏮').click();
      loop.click();
      const before = late();
      const bars = new Set<string>();
      let least = Infinity;
      const hear = async (time: number) => {
        // The kick comes four times in a bar: in each half of a second something is loud.
        for (const end = performance.now() + time; performance.now() < end;) {
          let peak = 0;
          for (const part = performance.now() + 500; performance.now() < part; await pause(5)) {
            peak = Math.max(peak, loudness());
            bars.add(find('.song-place').textContent!.split('.')[0]!);
          }
          least = Math.min(least, peak);
        }
      };
      await hear(2000);
      const { dial } = await touch('700.0');
      const hand = holding(dial);
      hand('pointerdown', 0);
      hand('pointermove', -60);
      await pause(300);
      hand('pointerup', -60);
      await hear(2000);
      const after = late();
      go.click();
      if ([...bars].join() !== '1') throw new Error(`くり返しの外へ出ました: ${[...bars].join('、')} 小節`);
      if (least < 0.05) throw new Error('音が途切れました');
      if (find('.song-place').textContent === undefined || root.querySelectorAll('.play.on').length !== 1) throw new Error('再生を止めると、flow も止まりました');
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      return `4 秒。音が間に合わなかったのは ${times(before, after)}`;
    }],
    ['ミキサーのフェーダー、M、S が効き、大きさの棒が動く', async () => {
      // The step before has turned a knob of the song, and the question about it would wait for a hand.
      await discard(app, root);
      await openSong(root);
      const code = () => app.source('song.onsa')!;
      const before = code();
      find('.window.front > .bar [role=tab]', 'ミキサー').click();
      await until('列が出ません', () => root.querySelectorAll('.column .fader').length === 4);
      const column = (id: string, selector: string) => find(`.column[data-id=${id}] ${selector}`);
      const tall = column('drums_ch', '.fader').getBoundingClientRect().height;
      if (tall < 60) throw new Error(`フェーダーの高さが ${tall.toFixed(0)} px です`);
      const zero = column('drums_ch', '.zero').getBoundingClientRect().top;
      const grip = () => { const { top, height } = column('drums_ch', '.grip').getBoundingClientRect(); return top + height / 2; };
      if (Math.abs(grip() - zero - 5 / 66 * tall) > 2) throw new Error('つまみが、-5 dB の所にありません');
      find('.transport .go').click();
      await until('音が出ません', () => loudness() > 0.05);
      const moved = await until('大きさの棒が動きません', () => (root.querySelector('.column[data-id=drums_ch] .bars b')?.getBoundingClientRect().height ?? 0) > 10);
      column('lead_ch', '.solo').click();
      const drums = () => column('drums_ch', '.bars b').getBoundingClientRect().height;
      const alone = await until('S で、ほかの列が消えません', () => drums() < 1, 5000);
      column('lead_ch', '.solo').click();
      await until('S を戻しても、音が戻りません', () => drums() > 10);
      if (code() !== before) throw new Error('S で、コードが変わりました');
      column('bass_ch', '.mute').click();
      await until('M がコードに入りません', () => code().includes('strip~(bass1, -7.0, 0.0, 0.0, false)'));
      const down = holding(column('drums_ch', '.fader'));
      down('pointerdown', 0);
      down('pointermove', 2 * tall);
      const quiet = await until('フェーダーを下げても、音が下がりません', () => drums() < tall / 4, 5000);
      down('pointerup', 2 * tall);
      await until('フェーダーの数がコードに入りません', () => code().includes('strip~(drums1, -60.0,'));
      for (let i = 0; i < 2; i++) {
        const was = code();
        column('drums_ch', '.fader').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
        await until('取り消せません', () => code() !== was);
      }
      if (code() !== before) throw new Error('取り消した後のコードが、元と違います');
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `フェーダーの高さ ${tall.toFixed(0)} px、鳴ってから棒が動くまで ${ms(moved)}、S からほかの棒が消えるまで ${ms(alone)}、下げてから棒が下がるまで ${ms(quiet)}`;
    }],
    ['つまみの線のとおりに音が変わり、握ると手が勝ち、放すと線に戻る', async () => {
      await discard(app, root);
      await openSong(root);
      const code = app.source('song.onsa');
      find('.window.front > .bar [role=tab]', '並び').click();
      const choice = find('select[aria-label="つまみの線を足す"]') as HTMLSelectElement;
      await until('つまみが並びません', () => choice.querySelector('option[value=".drums_ch.level"]') !== null);
      choice.value = '.drums_ch.level';
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      await until('線の面が出ません', () => (front('.curve')?.getBoundingClientRect().height ?? 0) > 60);
      const field = front('.curve')!;
      const { left, bottom } = field.getBoundingClientRect();
      // Down to nothing at the first quarter or so, and it stays there.
      for (const type of ['pointerdown', 'pointerup']) field.dispatchEvent(new PointerEvent(type, { clientX: left + 48, clientY: bottom - 4, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
      if (root.querySelectorAll('.window.front .point').length !== 2) throw new Error('押した所に、点が出ません');
      find('.window.front > .bar [role=tab]', 'ミキサー').click();
      const slot = () => find('.column[data-id=drums_ch] .fader');
      const drums = () => root.querySelector('.column[data-id=drums_ch] .bars b')?.getBoundingClientRect().height ?? 0;
      const tall = slot().getBoundingClientRect().height;
      find('.transport .go').click();
      await until('音が出ません', () => loudness() > 0.02);
      await until('フェーダーが、線の所まで下がりません', () => Number(slot().getAttribute('aria-valuenow')) < -59, 5000);
      const quiet = await until('線が下がっても、音が下がりません', () => drums() < tall / 4, 5000);
      slot().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      const held = await until('握っても、音が上がりません', () => drums() > tall / 2, 5000);
      slot().dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true }));
      await until('放しても、線に戻りません', () => Number(slot().getAttribute('aria-valuenow')) < -59 && drums() < tall / 4, 5000);
      if (app.source('song.onsa') !== code) throw new Error('コードが変わりました');
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `下がってから棒が下がるまで ${ms(quiet)}、握ってから棒が上がるまで ${ms(held)}`;
    }],
    ['コードの表を升目で直すと、鳴ったまま、その字だけが変わる', async () => {
      await discard(app, root);
      await openSong(root);
      const code = () => app.source('seq.onsa')!;
      const before = code();
      find('.window.front > .bar [role=tab]', '並び').click();
      await until('表の行が出ません', () => root.querySelector('.window.front .lane.of-table') !== null);
      find('.window.front .lane .name', 'drum_table').click();
      const cell = (line: number, column: number) => front(`.cell[data-line="${line}"][data-column="${column}"]`)!;
      const { width, height } = cell(0, 1).getBoundingClientRect();
      if (width < 20 || height < 20) throw new Error(`升目の大きさが ${width} × ${height} px です`);
      find('.transport .go').click();
      await until('音が出ません', () => loudness() > 0.02);
      const lost = late();
      const { left, top } = cell(1, 1).getBoundingClientRect();
      const hand = (type: string, x: number) => cell(1, 1).dispatchEvent(new PointerEvent(type, { clientX: left + 5 + x, clientY: top + 5, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
      hand('pointerdown', 0);
      hand('pointerup', 0);
      const changed = await until('コードが変わりません', () => code().includes('const SNARE: [U8; 16] = [0, 1, 0, 0, 1,'));
      if (code().length !== before.length) throw new Error('ほかの字も変わりました');
      await pause(600);
      if (loudness() === 0) throw new Error('音が止まりました');
      cell(1, 1).dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
      await until('取り消せません', () => code() === before);
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `押してからコードが変わるまで ${ms(changed)}、音が間に合わなかったのは ${times(lost, late())}`;
    }],
    ['コードの並びが鳴る前に見え、ノートに写し、コードに戻しても鳴る', async () => {
      await discard(app, root);
      await openSong(root);
      const code = () => app.source('song.onsa')!;
      const before = code();
      find('.window.front > .bar [role=tab]', '並び').click();
      const seen = await until('コードの並びが出ません', () => root.querySelectorAll('.window.front .lane.of-rule rect').length > 10);
      find('.window.front .lane.of-rule').click();
      if (root.querySelectorAll('.window.front .placed').length < 10) throw new Error('ノートが並びません');
      find('.transport .go').click();
      await until('音が出ません', () => loudness() > 0.02);
      find('.roll-tools button', 'ノートに写す').click();
      const placed = await until('ノートになりません', () => /line: midi\.Message at event/.test(code()));
      await until('写したノートの行が出ません', () => root.querySelector('.window.front .lane.of-rule') === null && find('.window.front .lane[aria-pressed=true]').textContent!.includes('line'));
      if (loudness() === 0) throw new Error('音が止まりました');
      find('.roll-tools button', 'コードにする').click();
      const written = await until('コードになりません', () => code().includes('line_clip~(now.beat, now.playing)'));
      await until('コードの並びが戻りません', () => root.querySelectorAll('.window.front .lane.of-rule rect').length > 10);
      await until('写した後、鳴りません', () => loudness() > 0.02);
      const field = front('.field')!;
      for (let i = 0; i < 2; i++) {
        const was = code();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
        await until('取り消せません', () => code() !== was);
      }
      if (code() !== before) throw new Error('取り消した後のコードが、元と違います');
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `開いてから見えるまで ${ms(seen)}、ノートに写すのに ${ms(placed)}、コードにするのに ${ms(written)}`;
    }],
    ['図の組を畳み、開くと元の図に戻る', async () => {
      await discard(app, root);
      await openSong(root);
      const code = app.source('song.onsa');
      find('.window.front > .bar [role=tab]', '図').click();
      await until('組が出ません', () => root.querySelectorAll('.chip').length === 4 && front('.box[data-id=hits]') !== null);
      const places = () => [...root.querySelectorAll<HTMLElement>('.window.front .box')].map((b) => `${b.dataset.id} ${b.style.left} ${b.style.top}`).sort().join();
      const before = places();
      const wide = (selector: string) => find(selector).getBoundingClientRect().width / find('.window.front .box').getBoundingClientRect().width;
      if (wide('.box[data-id=hits] .head') < 0.9) throw new Error('箱の頭が、箱の幅に広がっていません');
      find('.groups button', '全て畳む').click();
      const time = await until('組が一つの箱になりません', () => root.querySelectorAll('.box.group').length === 4 && front('.box[data-id=hits]') === null);
      if (wide('.box.group .head') < 0.9) throw new Error('組の箱の頭が、箱の幅に広がっていません');
      find('.groups button', '全て開く').click();
      if (places() !== before) throw new Error('開いた後の箱の場所が、畳む前と違います');
      if (app.source('song.onsa') !== code) throw new Error('コードが変わりました');
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `畳むまで ${ms(time)}`;
    }],
    ['組が一つの flow になり、音が続き、元にばらせる', async () => {
      await discard(app, root);
      await openSong(root);
      const code = app.source('song.onsa');
      find('.window.front > .bar [role=tab]', '図').click();
      await until('組が出ません', () => root.querySelectorAll('.chip').length === 4);
      find('.transport .go').click();
      await until('鳴りません', () => loudness() > 0.01);
      find('.chip .name', 'drums').click();
      find('.actions button', '一つの flow にする').click();
      find('.actions button', 'まとめる').click();
      const time = await until('一つの flow になりません', () => front('.box[data-id=drums_part1]') !== null && front('.box[data-id=hits]') === null);
      const swapped = await until('音が新しい版になりません', () => /drums_part1/.test(front('.anew')?.textContent ?? ''));
      await until('まとめた後、鳴りません', () => loudness() > 0.01);
      front('.box[data-id=drums_part1]')!.click();
      find('.actions button', '元にばらす').click();
      await until('元にばらせません', () => front('.box[data-id=hits]') !== null && front('.box[data-id=drums_part1]') === null);
      const lines = (text: string) => text.split('\n').filter((l) => l.trim() !== '').sort().join('\n');
      if (lines(app.source('song.onsa') ?? '') !== lines(code ?? '')) throw new Error('ばらした後の行が、まとめる前と違います');
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `図が変わるまで ${ms(time)}、音が替わるまでさらに ${ms(swapped)}`;
    }],
    ['手で置いたノートが、置いた時に鳴り、止めると残らない', async () => {
      await discard(app, root);
      await reopen();
      find('.sidebar button', 'keys').click();
      find('.window.front > .bar [role=tab]', '並び').click();
      await until('並びの面が出ません', () => (front('.sheet')?.getBoundingClientRect().height ?? 0) > 60 && front('.ruler span + span') !== null);
      await pause(100);
      const [field, ruler, sheet] = [front('.field')!, front('.ruler')!, front('.sheet')!];
      const [first, second] = [...ruler.querySelectorAll('span')].map((s) => s.getBoundingClientRect().left) as [number, number];
      const beat = (second - first) / 4 / (Number(ruler.querySelectorAll('span')[1]!.textContent) - 1);
      const pull = (on: Element, x: number, y: number, by: number) => {
        const hand = (type: string, clientX: number) => on.dispatchEvent(new PointerEvent(type, { clientX, clientY: y, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
        hand('pointerdown', x);
        hand('pointermove', x + by);
        hand('pointerup', x + by);
      };
      // The second half of each turn of the loop, which is a second long.
      pull(ruler, first + 0.2 * beat, ruler.getBoundingClientRect().top + 4, 1.6 * beat);
      const { top, height } = sheet.getBoundingClientRect();
      const [x, y] = [first + 1.1 * beat, top + height / 2];
      pull(field, x, y, 0.3 * beat);
      // This dialog may stand over it, so the place is asked of the note itself.
      const note = front('.placed')?.getBoundingClientRect();
      if (!note || x < note.left || x > note.right || y < note.top - 1 || y > note.bottom + 1) throw new Error('押した所に、ノートが出ません');
      find('.transport .go').click();
      const begins: number[] = [];
      // The ear hears less than one turn of a low note, so one that fades goes over and under the line many times.
      for (let [end, last] = [performance.now() + 4300, -1]; performance.now() < end; await pause(2)) {
        if (loudness() <= 0.02) continue;
        const now = context!.currentTime;
        if (now - last > 0.2) begins.push(now);
        last = now;
      }
      if (begins.length < 3) throw new Error(`4 回くり返す間に、${begins.length} 回しか鳴りません`);
      const turns = begins.slice(1).map((t, i) => t - begins[i]!);
      const off = Math.max(...turns.map((t) => Math.abs(t - 1)));
      if (off > 0.06) throw new Error(`鳴る間隔が ${turns.map((t) => ms(1000 * t)).join('、')} です`);
      await until('ノートが鳴りません', () => loudness() > 0.02);
      find('.transport .go').click();
      const gone = await until('止めても、音が残ります', () => loudness() < 0.001, 3000);
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
      if (front('.placed') !== null) throw new Error('取り消しても、ノートが残ります');
      find('header button', '全て止める').click();
      return `1 秒ごとのノートのずれは ${ms(1000 * off)} まで（画面から測った値）、止めてから消えるまで ${ms(gone)}`;
    }],
    ['「＋」で、空の flow に入力と升目と列ができ、鳴り、取り消すと元に戻る', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', { 'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n', 'main.onsa': '@export\npub flow main() -> F32 at sample {\n  0.0\n}\n' }));
      const code = () => app.source('main.onsa')!;
      const before = code();
      const wait = async (what: string, words: string) => {
        const time = await until(`${what}が書かれません`, () => code().includes(words));
        await until(`${what}の後の検査が終わりません`, () => find('.errors h2').textContent === '誤りはありません');
        return time;
      };
      const pick = async (label: string, value: string) => {
        const choice = () => front(`select[aria-label="${label}"]`) as HTMLSelectElement | null;
        await until(`「${label}」に、選ぶ物が出ません`, () => choice()?.offsetParent != null && [...choice()!.options].some((o) => o.value === value));
        choice()!.value = value;
        choice()!.dispatchEvent(new Event('change', { bubbles: true }));
      };
      await until('flow が開きません', () => front('.adds') !== null);
      find('.window.front > .bar [role=tab]', '並び').click();
      find('.adds button', '＋ ノートの入力').click();
      const input = await wait('入力', 'notes: midi.Message at event');
      await pick('音源をつなぐ', '+');
      await wait('音源', 'tone1 = tone~(notes)');
      find('.transport .go').click();
      await pick('升目を足す', 'steps');
      const table = await wait('升目', 'steps1 = steps~(');
      await pick('音源をつなぐ', '+');
      await wait('打楽器', 'tone1 + hit1');
      await until('音が出ません', () => loudness() > 0.05);
      const lost = late();
      find('.window.front > .bar [role=tab]', 'ミキサー').click();
      await pick('ミキサーの列を足す', 'hit1');
      const column = await wait('列', 'hit_ch = strip~(hit1');
      await until('フェーダーが出ません', () => (front('.column[data-id=hit_ch] .fader')?.getBoundingClientRect().height ?? 0) > 60);
      await pause(800);
      if (loudness() === 0 && (await most(1500)).peak === 0) throw new Error('音が止まりました');
      const after = late();
      find('header button', '全て止める').click();
      await until('音が止まりません', () => loudness() === 0);
      find('.window.front > .bar [role=tab]', '並び').click();
      for (let i = 0; i < 5; i++) {
        const was = code();
        find('.window.front .timeline-face').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true }));
        await until('取り消せません', () => code() !== was);
      }
      if (code() !== before) throw new Error('5 回取り消しても、元に戻りません');
      return `書かれるまで、入力は ${ms(input)}、升目は ${ms(table)}、列は ${ms(column)}。音が間に合わなかったのは ${times(lost, after)}`;
    }],
    ['コードの行の印から面へ飛び、面から行へ戻る', async () => {
      await discard(app, root);
      await openSong(root);
      const line = (words: string) => find('.window.front .cm-line', words);
      await until('印が出ません', () => line('lead_notes:').querySelector('.seen-in') !== null);
      const mark = line('lead_notes:').querySelector<HTMLElement>('.seen-in')!;
      const { left, top, width, height } = mark.getBoundingClientRect();
      const met = document.elementsFromPoint(left + width / 2, top + height / 2).find((e) => !e.closest('dialog'));
      if (met !== mark) throw new Error('印に手が届きません');
      const tall = line('lead_notes:').getBoundingClientRect().height;
      const plain = line('beat: F64').getBoundingClientRect().height;
      if (Math.abs(tall - plain) > 0.5) throw new Error(`印で、行の高さが ${plain} から ${tall} px になりました`);
      line('let line =').querySelector<HTMLElement>('.seen-in')!.click();
      await until('「並び」のその行が出ません', () => front('.lane.of-rule[aria-pressed=true]') !== null);
      find('.window.front .roll-tools button', 'コードの行').click();
      await until('コードに戻りません', () => (front('.code-editor')?.offsetHeight ?? 0) > 0);
      line('let bass_ch').querySelector<HTMLElement>('.seen-in')!.click();
      await until('「ミキサー」のその列が出ません', () => (front('.column[data-id=bass_ch]')?.offsetHeight ?? 0) > 0);
      find('.window.front > .bar [role=tab]', 'コード').click();
      return `${root.querySelectorAll('.window.front .seen-in').length} 行に印`;
    }],
    ['列に足りない物が分かり、押すと足せる', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', { 'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n', 'main.onsa': '@export\npub flow main() -> F32 at sample {\n  let a = loud~(0.1 at sample, -6.0)\n  a\n}\n\nflow loud(x: F32 at sample, @param(min: -60.0, max: 6.0, default: 0.0) level: F32 at param) -> F32 at sample {\n  x * level\n}\n' }));
      await until('flow が開きません', () => front('.adds') !== null);
      find('.window.front > .bar [role=tab]', 'ミキサー').click();
      const press = async (label: string) => {
        await until(`「${label}」が出ません`, () => front('.hint button')?.textContent === label);
        front('.hint button')!.click();
      };
      await press('単位を dB にする');
      await until('フェーダーが出ません', () => (front('.column[data-id=a] .fader')?.getBoundingClientRect().height ?? 0) > 60);
      await press('loud に on を足す');
      const time = await until('M が出ません', () => front('.column[data-id=a] .mute') !== null);
      const code = app.source('main.onsa')!;
      if (!code.includes('loud~(0.1 at sample, -6.0, true)')) throw new Error('呼ぶ所に true が入りません');
      return `押してから M が出るまで ${ms(time)}`;
    }],
    ['機器の入力が flow を通り、切るとすぐ消える', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', THROUGH));
      await until('flow が開きません', () => front('.gui-face') !== null);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      await until('入れる音が出ません', () => front('select[aria-label="x に入れる音"]') !== null);
      const pick = (kind: string) => {
        const choice = find('.window.front select[aria-label="x に入れる音"]') as HTMLSelectElement;
        choice.value = kind;
        choice.dispatchEvent(new Event('change', { bubbles: true }));
      };
      pick('right');
      find('.window.front .play').click();
      await until('音が止まっていません', () => find('.window.front .play').classList.contains('on') && loudness() === 0);
      if (find('.let-in').classList.contains('on')) find('.let-in').click();
      // No microphone is asked for: the right side of this one is a tone, and the left one says nothing.
      const tone = new OscillatorNode(context!, { frequency: 330 });
      const quiet = new GainNode(context!, { gain: 0.2 });
      const sides = new ChannelMergerNode(context!, { numberOfInputs: 2 });
      const microphone = new MediaStreamAudioDestinationNode(context!, { channelCount: 2 });
      tone.connect(quiet).connect(sides, 0, 1).connect(microphone);
      tone.start();
      const devices = navigator.mediaDevices as { getUserMedia?: unknown };
      devices.getUserMedia = async () => microphone.stream;
      try {
        find('.let-in').click();
        const opened = await until('入力が聞こえません', () => loudness() > 0.1, 5000);
        const lost = late();
        const { peak } = await most(1500);
        if (peak > 0.25) throw new Error(`大きさが ${peak.toFixed(2)} に変わりました（0.2 のはず）`);
        const after = late();
        pick('left');
        await until('左に、右の音が入っています', () => loudness() < 0.001);
        pick('sum');
        await until('和に、右の音が入りません', () => loudness() > 0.1);
        find('.let-in').click();
        const shut = await until('切っても音が残ります', () => loudness() < 0.001);
        return `入れてから聞こえるまで ${ms(opened)}、切ってから消えるまで ${ms(shut)}、音が間に合わなかったのは ${times(lost, after)}`;
      } finally {
        delete devices.getUserMedia;
        tone.stop();
        if (find('.let-in').classList.contains('on')) find('.let-in').click();
      }
    }],
    ['MIDI の鍵で鳴り、弾いた間隔が揺れず、抜くと音が残らない', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', GATE));
      await until('flow が開きません', () => front('.gui-face') !== null);
      find('.window.front .play').click();
      await until('鳴り始めません', () => find('.window.front .play').classList.contains('on'));
      const box = find('.device-sheet label input') as HTMLInputElement;
      const steady = box.checked;
      if (!steady) box.click();
      const wanted = localStorage.getItem('onsa-kobo.midi-devices');
      if (!keys) {
        alone = true;
        find('.device-sheet button', 'MIDI の機器を使う').click();
        await until('MIDI が開きません', () => keys !== undefined);
      }
      try {
        keys!.plug(true);
        // Each stroke reaches the page later than the hand made it, now more and now less.
        const [gap, lates] = [90, [2, 6, 3, 7, 2, 5]];
        const begin = performance.now() + 30;
        for (const [i, slow] of [...lates, ...lates].entries()) {
          const at = begin + i * gap;
          for (const [time, message] of [[at, noteOn(60)], [at + 40, noteOff(60)]] as const) {
            await until('時間が進みません', () => performance.now() >= time + slow);
            keys!.play(message, time);
          }
        }
        await pause(60);
        const { sampleRate } = context!;
        const heard = new Float32Array(tape!.fftSize);
        tape!.getFloatTimeDomainData(heard);
        const strokes = [...heard.keys()].filter((i) => i > 0 && heard[i]! > 0.1 && heard[i - 1]! <= 0.1);
        const gaps = strokes.slice(1).map((s, i) => 1000 * (s - strokes[i]!) / sampleRate);
        if (gaps.length === 0) throw new Error('弾いた音が聞こえません');
        const off = Math.max(...gaps.map((g) => Math.abs(g - gap)));
        if (off > 2) throw new Error(`${gap} ms ごとに弾いた音が、${gaps.map((g) => g.toFixed(1)).join('、')} ms で鳴りました`);
        keys!.play(noteOn(64), performance.now());
        await until('鍵の音が出ません', () => loudness() > 0.1);
        keys!.plug(false);
        const time = await until('抜いた後も音が残ります', () => loudness() < 0.001);
        return `${gap} ms ごとの鍵のずれは ${off.toFixed(2)} ms まで（届くまでの違いは 5 ms）、抜いてから消えるまで ${ms(time)}${alone ? '。MIDI の機器を使う前に、ページを読み直してください' : ''}`;
      } finally {
        keys?.plug(false);
        if (box.checked !== steady) box.click();
        // What the user has chosen is not touched by this.
        if (wanted === null) localStorage.removeItem('onsa-kobo.midi-devices');
        else localStorage.setItem('onsa-kobo.midi-devices', wanted);
      }
    }],
    ['Onsa で書いた画面のつまみを回すと、音が変わる', async () => {
      await discard(app, root);
      find('header button', '画面の見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="tone.tone"]') !== null);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      const shown = await until('画面が出ません', () => front('.own-screen [role=slider]') !== null);
      const paper = find('.window.front .own-screen canvas') as HTMLCanvasElement;
      await until('絵が描かれません', () => inked(paper) > 0.5);
      const slider = find('.window.front .own-screen [role=slider]');
      const dial = find('.window.front .knob[data-id=cutoff] .dial');
      const value = () => Number(dial.getAttribute('aria-valuenow'));
      if (dial.getClientRects().length > 0) throw new Error('自動の GUI が畳まれていません');
      find('.window.front .folding button').click();
      if (dial.getClientRects().length === 0) throw new Error('自動の GUI が開きません');
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.1);
      await pause(200);
      const { peak: bright } = await most(300);
      const lost = late();
      const { left, top, width } = paper.getBoundingClientRect();
      const [one, from] = [width / 188, value()];
      const hand = (type: string, y: number) => paper.dispatchEvent(new PointerEvent(type, { clientX: left + 80 * one, clientY: top + y * one, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
      hand('pointerdown', 90);
      hand('pointermove', 126);
      const turned = await until('下のつまみが付いて来ません', () => value() < from / 2);
      if (Math.abs(value() / from / 100 ** -0.2 - 1) > 0.02) throw new Error(`36 点引いて ${from} が ${value()} になりました`);
      hand('pointermove', 600);
      const heard = await until('音が変わりません', () => loudness() < bright * 0.7);
      hand('pointerup', 600);
      const end = value();
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }));
      slider.dispatchEvent(new KeyboardEvent('keyup', { key: 'PageUp', bubbles: true }));
      if (!(value() > end)) throw new Error('キーで回りません');
      const [usual, longest] = await frames();
      return `絵が出るまで ${ms(shown)}、引いてから値が変わるまで ${ms(turned)}、音が変わるまで ${ms(heard)}（大きさ ${bright.toFixed(2)} → ${loudness().toFixed(2)}）、画面の一コマは ${usual} ms（長い時 ${longest} ms）、音が間に合わなかったのは ${times(lost, late())}`;
    }],
    ['Onsa で書いた画面の計算と描く時間が、一コマに収まる', async () => {
      /** Of so many frames, after so many others: right after the opening the numbers differ, in Node several times. */
      const cost = async (points: number, before: number, count: number) => {
        const after = async (frames: number) => {
          const end = app.screenTimes!.frames + frames;
          await until(`${frames} コマが進みません`, () => app.screenTimes!.frames >= end, 20_000);
          return { ...app.screenTimes! };
        };
        find('.window.front > .bar [role=tab]', 'GUI').click();
        await until('画面が出ません', () => front('.own-screen [role=slider]') !== null);
        find('.window.front .play').click();
        await until('音が出ません', () => loudness() > 0.1);
        const from = await after(before);
        const to = await after(count);
        const [ran, drew] = [to.frames - from.frames, to.drawn - from.drawn];
        if (drew < ran / 2) throw new Error(`${ran} コマのうち ${drew} コマしか描かれません`);
        if (to.points !== points) throw new Error(`折れ線の点が ${points} 個でなく ${to.points} 個です`);
        const trouble = front('.own-screen .bad')?.textContent;
        if (trouble) throw new Error(trouble);
        const [flow, drawing] = [(to.flow - from.flow) / ran, (to.drawing - from.drawing) / ran];
        const words = `flow ${flow.toFixed(3)} ms と描く ${drawing.toFixed(3)} ms`;
        if (flow + drawing > 1000 / 60) throw new Error(`一コマに ${words} かかります`);
        return words;
      };
      const reopen = async (files: Record<string, string>) => {
        await app.open(new MemoryFolder('p', files));
        await until('flow が開きません', () => root.querySelector('.window[aria-label="tone.tone"]') !== null);
      };
      await discard(app, root);
      find('header button', '画面の見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="tone.tone"]') !== null);
      const files = Object.fromEntries(['onsa.toml', 'tone.onsa', 'tone_face.onsa', 'hand.onsa', 'knob.onsa', 'pen.onsa'].map((path) => [path, app.source(path)!]));
      const early = await cost(128, 0, 60);
      await reopen({ ...files, ...manyPoints(files) });
      const dense = await cost(128 + 4096, 240, 120);
      await reopen(files);
      const plain = await cost(128, 240, 120);
      return `一コマごとに、見本の画面は ${plain}、4096 点の折れ線を足すと ${dense}（60 fps なら合わせて 16.7 ms まで）。開いてすぐの 60 コマは、見本で ${early}`;
    }],
    ['スペクトログラムに切り替わり、1 kHz の音が 1 kHz に出る', async () => {
      const chosen = app.eye;
      await discard(app, root);
      await app.open(new MemoryFolder('p', SINE));
      await until('flow が開きません', () => root.querySelector('.window[aria-label="main.sine"]') !== null);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.1);
      const lost = late();
      try {
        find('.window.front .eyes button', '波形').click();
        await pause(200);
        if (inked(find('.window.front .outgoing .trace') as HTMLCanvasElement) < 0.2) throw new Error('波形が描かれていません');
        find('.window.front .eyes button', 'スペクトログラム').click();
        const plate = find('.window.front .heights .plate');
        const reading = find('.window.front .heights output');
        plate.scrollIntoView({ block: 'center' });
        const spent = () => ({ ...app.heightsTimes! });
        const shown = await until('絵が出ません', () => spent().columns > 0);
        await until('60 コマが進みません', () => spent().frames >= 60);
        const { left, right, top, height } = plate.getBoundingClientRect();
        const point = (part: number) => {
          plate.dispatchEvent(new PointerEvent('pointermove', { clientX: right - 4, clientY: top + part * height, bubbles: true }));
          return reading.textContent!;
        };
        // All rows from the top down: the strongest is the tone.
        const rows = Array.from({ length: 360 }, (_, i) => point((i + 0.5) / 360)).map((words) => {
          const [, hertz, sign, size] = /^([\d.]+) Hz.*?(−?)(\d+) dB/.exec(words) ?? [];
          return { words, hertz: Number(hertz), decibels: Number(size) * (sign ? -1 : 1) };
        });
        const strongest = rows.reduce((a, b) => (b.decibels > a.decibels ? b : a));
        if (Math.abs(strongest.hertz / 1000 - 1) > 0.03 || Math.abs(strongest.decibels + 6) > 1.5) throw new Error(`一番強い所が ${strongest.words} です`);
        const canvas = plate.querySelector('canvas')!;
        const pixel = (hertz: number) => canvas.getContext('2d')!.getImageData(canvas.width - 5, Math.floor(rows.findIndex((r) => r.hertz <= hertz)), 1, 1).data.slice(0, 3).join();
        if (pixel(1000) === pixel(100)) throw new Error('音のある所と無い所が、同じ色です');
        const from = spent();
        const [middle, longest] = await frames();
        const to = spent();
        const count = to.frames - from.frames;
        const cost = (what: 'making' | 'drawing') => `${((to[what] - from[what]) / count).toFixed(2)} ms`;
        find('.window.front .play').click();
        await until('音が止まりません', () => loudness() === 0);
        await pause(100);
        const still = spent().columns;
        await pause(200);
        if (spent().columns !== still) throw new Error('止めても計算が続いています');
        plate.dispatchEvent(new PointerEvent('pointerleave', { clientX: left }));
        return `一番強い所は ${strongest.words}。絵が出るまで ${ms(shown)}、一コマに計算 ${cost('making')}・描く ${cost('drawing')}（${context!.sampleRate} Hz、${count} コマで ${to.columns - from.columns} 列）、画面のコマの間隔は真ん中が ${middle} ms、一番長い物が ${longest} ms、音が間に合わなかったのは ${times(lost, late())}`;
      } finally {
        find('.window.front .eyes button', chosen === 'heights' ? 'スペクトログラム' : '波形').click();
      }
    }],
    ['大きな値を写す行に印が付き、大きすぎる値の行はそう言い、音は途切れない', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', TAPE));
      await until('flow が開きません', () => front('.cm-instance') !== null);
      find('.window.front [aria-label="広げる、戻す"]').click();
      const box = find('.scopes input') as HTMLInputElement;
      if (!box.checked) box.click();
      const line = (words: string) => find('.window.front .cm-line', words);
      const place = () => ['let phase', 'let old', 'let line'].map((words) => line(words).getBoundingClientRect()).map(({ top, height }) => `${top.toFixed(1)} ${height.toFixed(1)}`).join('、');
      const plain = line('let phase').getBoundingClientRect().height;
      const marked = await until('印が出ません', () => front('.copies') !== null);
      const mark = line('let old').querySelector<HTMLElement>('.copies');
      if (!mark || root.querySelectorAll('.window.front .copies').length !== 1) throw new Error('印の行が違います');
      const { left, top, width, height } = mark.getBoundingClientRect();
      if (document.elementsFromPoint(left + width / 2, top + height / 2).find((e) => !e.closest('dialog')) !== mark) throw new Error('印に手が届きません');
      if (Math.abs(line('let old').getBoundingClientRect().height - plain) > 0.5) throw new Error('印で、行の高さが変わりました');
      const before = place();
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.2);
      const told = await until('大きすぎる値の行に、何も出ません', () => line('let tape').querySelector('.untold')?.textContent === '大きいので、値は出しません');
      await until('ほかの行の値が出ません', () => /\d/.test(line('let phase').querySelector('.line-value')?.textContent ?? ''));
      if (place() !== before) throw new Error('値が出ると、行が動きます');
      if (line('let old').querySelector('.copies') !== mark) throw new Error('値の入り切りで、印が作り直されます');
      const lost = late();
      const { silent } = await most(1500);
      const after = late();
      if (silent) throw new Error('音が途切れました');
      find('.window.front .play').click();
      await until('音が止まりません', () => loudness() === 0);
      return `「${mark.textContent}」が ${ms(marked)} で出る。10 秒分の値を持つ flow の行の値を見ている 1.5 秒の間、音が間に合わなかったのは ${times(lost, after)}（値の案内まで ${ms(told)}）`;
    }],
    ['if の枝の部品は、選ばれている間だけ動き、選び直すと続きから鳴る', async () => {
      await discard(app, root);
      await app.open(new MemoryFolder('p', BRANCH));
      await until('flow が開きません', () => root.querySelector('.window[aria-label="main.branch"]') !== null);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      await until('スイッチが出ません。コンパイラが古い時は、app で npm run compiler を実行します', () => front('.knob[data-id=on] input') !== null);
      const chosen = find('.window.front .knob[data-id=on] input');
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.1);
      const before = loudness();
      chosen.click();
      const stopped = await until('枝を離れても、音が止まりません', () => loudness() === 0);
      await pause(1000);
      chosen.click();
      await until('選び直しても、鳴りません', () => loudness() > 0.05);
      // All of the last samples are of the time after it.
      await pause(20);
      const again = loudness();
      find('.window.front .play').click();
      await until('音が止まりません', () => loudness() === 0);
      if (Math.abs(again - before) > 0.07) throw new Error(`大きさ ${before.toFixed(2)} で止まった部品が、1 秒後に ${again.toFixed(2)} から鳴りました`);
      return `大きさ ${before.toFixed(2)} で枝を離れ、${ms(stopped)} で消え、1 秒後に ${again.toFixed(2)} から続く`;
    }],
    ['組、配列、名前で選ぶつまみが並び、回すと音が変わり、コードの default になる', async () => {
      await discard(app, root);
      find('header button', 'つまみの見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="knobs.knobs"]') !== null);
      find('.window.front > .bar [role=tab]', 'GUI').click();
      await until('つまみの枠が出ません。コンパイラが古い時は、app で npm run compiler を実行します', () => root.querySelectorAll('.window.front .knob-frame').length === 3);
      find('.window.front [aria-label="広げる、戻す"]').click();
      const cells = [...root.querySelectorAll<HTMLElement>('.window.front .knob-row .knob')];
      const tops = new Set(cells.map((c) => c.getBoundingClientRect().top.toFixed(0)));
      if (cells.length !== 8 || tops.size !== 1) throw new Error(`段のスイッチ ${cells.length} 個が、${tops.size} 行に並んでいます`);
      const wide = [...root.querySelectorAll<HTMLElement>('.window.front .knobs *')].find((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'visible' && getComputedStyle(e).display !== 'inline');
      if (wide) throw new Error(`${wide.className || wide.tagName} の中身がはみ出しています`);
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.05);
      const lost = late();
      // All the steps off, and one after the other on again.
      const ticks = cells.map((c) => c.querySelector('input')!);
      for (const tick of ticks) if (tick.checked) tick.click();
      await until('段を全て切っても、音が残ります', () => loudness() < 0.001);
      for (const tick of ticks) tick.click();
      await until('段を入れても、鳴りません', () => loudness() > 0.05);
      /** How often it goes through zero, in a thousand samples: a saw of 110 Hz seldom, a noise at every few. */
      const brightness = async () => {
        await pause(120);
        const heard = new Float32Array(tape!.fftSize);
        tape!.getFloatTimeDomainData(heard);
        return 1000 * heard.filter((v, i) => i > 0 && v > 0 !== heard[i - 1]! > 0).length / heard.length;
      };
      const dark = await brightness();
      const choose = (id: string, words: string) => {
        const list = find(`.window.front .knob[data-id="${id}"] select`) as HTMLSelectElement;
        list.value = [...list.options].find((o) => o.textContent === words)!.value;
        list.dispatchEvent(new Event('change', { bubbles: true }));
      };
      choose('source', '雑音');
      const bright = await brightness();
      if (!(bright > 50 + dark)) throw new Error(`のこぎり波を雑音に替えても、音が変わりません（千サンプルに零を通る回数が ${dark.toFixed(0)} → ${bright.toFixed(0)}）`);
      choose('eq.1.shape', '高い側');
      find('.window.front .knob[data-id="eq.1.shape"] .out').click();
      await until('default がコードに入りません', () => app.source('knobs.onsa')!.includes('gain: -6.0, shape: Shape.High }'));
      const all = find('.window.front .knob-row .heading button');
      if (getComputedStyle(all).visibility !== 'visible') throw new Error('並びの「default にする」が出ません');
      all.click();
      await until('並びの default がコードに入りません', () => app.source('knobs.onsa')!.includes('default: [true, true, true, true, true, true, true, true]'));
      await until('誤りが出ました', () => find('.errors h2').textContent === '誤りはありません');
      const { silent } = await most(400);
      if (silent) throw new Error('コードを直すと、音が途切れます');
      const [usual, longest] = await frames();
      find('.window.front .play').click();
      await until('音が止まりません', () => loudness() === 0);
      return `枠 3 つ、スイッチの列、名前の一覧。一コマは ${usual} ms（長い時 ${longest} ms）、音が間に合わなかったのは ${times(lost, late())}`;
    }],
    ['図の箱の中で、組と名前のつまみを回すと、コードの値が変わる', async () => {
      await discard(app, root);
      find('header button', 'つまみの見本').click();
      await until('見本が開きません', () => root.querySelector('.window[aria-label="knobs.knobs"]') !== null);
      const files = Object.fromEntries(['onsa.toml', 'bands.onsa', 'knobs.onsa'].map((path) => [path, app.source(path)!]));
      await app.open(new MemoryFolder('p', { ...files, 'knobs.onsa': files['knobs.onsa']!.replace('band~(low, eq[1])', 'band~(low, Band { freq: 900.0, gain: 3.0, shape: Shape.Low })') }));
      await until('flow が開きません', () => root.querySelector('.window[aria-label="knobs.knobs"]') !== null);
      find('.window.front > .bar [role=tab]', '図').click();
      await until('図が出ません', () => front('.box[data-id=middle] button') !== null);
      find('.window.front .box[data-id=middle] button').click();
      await until('箱の中のつまみが出ません', () => front('.box[data-id=middle] .knob[data-id=".middle.b.shape"] select') !== null);
      const box = find('.window.front .box[data-id=middle]').getBoundingClientRect();
      const inside = find('.window.front .box[data-id=middle] .knob-frame').getBoundingClientRect();
      if (inside.right > box.right + 1) throw new Error('組の枠が、箱からはみ出しています');
      find('.window.front .play').click();
      await until('音が出ません', () => loudness() > 0.05);
      const list = find('.window.front .box[data-id=middle] .knob[data-id=".middle.b.shape"] select') as HTMLSelectElement;
      list.value = '2';
      list.dispatchEvent(new Event('change', { bubbles: true }));
      await until('コードが変わりません', () => app.source('knobs.onsa')!.includes('band~(low, Band { freq: 900.0, gain: 3.0, shape: Shape.High })'));
      find('.window.front .play').click();
      await until('音が止まりません', () => loudness() === 0);
      return '箱の中で選んだ名前が、コードの値になる';
    }],
  ];
}

/** The screen of the example with a line of 4096 points, all of which move with the sound. */
function manyPoints(files: Record<string, string>): Record<string, string> {
  const wave = '  pen.wave!(Ink.Accent, WAVE, wave)\n';
  return {
    'pen.onsa': files['pen.onsa']!.replace(/(WORDS: U32 = )\d+/, (_, head) => `${head}9000`),
    'tone_face.onsa': files['tone_face.onsa']!.replace(wave, `${wave}  var points: [[F32; 2]; 4096] = [[0.0; 2]; 4096]
  for i in 0 ..< 4096 {
    points[i][0] = WAVE.x + WAVE.w * F32.from(i) / 4096.0
    points[i][1] = WAVE.y + 22.0 - 22.0 * wave[i % 128]
  }
  pen.polyline!(Ink.Accent, points)
`),
  };
}
