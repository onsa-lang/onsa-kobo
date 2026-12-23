// The way through stage 1 in a real browser, in one press: `http://localhost:5170/?check` (KT-7). The tests
// in Node cannot see the Worker, the AudioWorklet, the clock of the sound and the files of the browser.
import { PageFolder, browserHost } from './host/browser.ts';
import type { App } from './ui/app.ts';
import { h, put } from './ui/dom.ts';
import { Project } from './project/project.ts';

let context: AudioContext | undefined;
let ear: AnalyserNode | undefined;

/** The page's own host, with an ear on the voices. The volume is behind it and changes nothing here. */
export const host = browserHost((made) => {
  if (!ear) {
    context = made;
    ear = new AnalyserNode(made, { fftSize: 256 });
  }
  return ear;
});

function loudness(): number {
  if (!ear) return 0;
  const samples = new Float32Array(ear.fftSize);
  ear.getFloatTimeDomainData(samples);
  return samples.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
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

export function offer(app: App, root: HTMLElement): void {
  const lines: string[] = [];
  const list = h('pre', { style: 'user-select: text; margin: 0; white-space: pre-wrap' });
  const copy = h('button', { hidden: true, onclick: () => void navigator.clipboard.writeText(list.textContent ?? '') }, '結果をコピー');
  const start = h('button', {
    class: 'play',
    onclick: async () => {
      start.disabled = true;
      let failed = 0;
      for (const [name, step] of steps(app, root)) {
        try {
          lines.push(`○ ${name}: ${await step()}`);
        } catch (e) {
          failed++;
          lines.push(`× ${name}: ${e instanceof Error ? e.message : String(e)}`);
        }
        put(list, lines.join('\n'));
      }
      lines.push(failed ? `${failed} 個が通りませんでした` : '全て通りました', navigator.userAgent);
      put(list, lines.join('\n'));
      copy.hidden = false;
    },
  }, '確かめを始める');
  document.body.append(h('dialog', { open: true, style: 'position: fixed; inset: auto 16px 16px auto; margin: 0; max-width: 560px; z-index: 9; border: 1px solid; border-radius: 8px; background: var(--panel); color: inherit' },
    h('p', {}, '段 1 の通しの確かめ。声のような音が 5 秒ほど鳴ります。'), start, copy, list));
}

function steps(app: App, root: HTMLElement): [string, () => Promise<string>][] {
  const find = (selector: string, words = '') => {
    const found = [...root.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? '').includes(words));
    if (!found) throw new Error(`画面に ${selector}「${words}」がありません`);
    return found;
  };
  const ms = (n: number) => `${n.toFixed(0)} ms`;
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
      await until('コードが出ません', () => root.querySelector('.cm-line .cm-keyword') !== null);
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
      await until('つまみが出ません', () => root.querySelector('.knob') !== null);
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
      const editor = find('.window .cm-content');
      find('[role=tab]', 'コード').click();
      editor.focus();
      getSelection()!.selectAllChildren(find('.window .cm-line'));
      getSelection()!.collapseToStart();
      await pause(50);
      document.execCommand('insertText', false, 'x ');
      const time = await until('誤りが出ません', () => /誤り \d/.test(find('.errors h2').textContent ?? ''));
      if (loudness() < 0.001) throw new Error('音が止まりました');
      if (!root.querySelector('.window .cm-error')) throw new Error('下線がありません');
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
      const editor = find('.window .cm-content');
      const before = editor.textContent;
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
      if (editor.textContent !== before) throw new Error('消しても元に戻りません');
      return `${width.toFixed(0)} × ${height.toFixed(0)}`;
    }],
    ['vim のキーに切り替え、戻す', async () => {
      const box = find('.vim input') as HTMLInputElement;
      const was = box.checked;
      const turn = async (on: boolean) => {
        if (box.checked !== on) box.click();
        await until('切り替わりません', () => (root.querySelector('.window .cm-vim-panel') !== null) === on);
        await pause(50);
      };
      await turn(false);
      const from = performance.now();
      await turn(true);
      const loaded = performance.now() - from - 50;
      const editor = find('.window .cm-content');
      const before = editor.textContent;
      const press = async (key: string) => {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'Escape' ? 27 : 0, bubbles: true, cancelable: true }));
        await pause(50);
        if (document.activeElement !== editor) throw new Error(`${key} の後で、編集の画面がキーを失いました`);
      };
      try {
        editor.focus();
        await press('Escape');
        document.execCommand('insertText', false, 'x');
        if (editor.textContent !== before) throw new Error('命令の間に、字が入りました');
        await press('i');
        document.execCommand('insertText', false, '音');
        await pause(50);
        if (editor.textContent === before) throw new Error('i の後で、字が入りません');
        await press('Escape');
        await press('u');
        if (editor.textContent !== before) throw new Error('u で戻りません');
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
    ['保存していない変更が残っていない', async () => {
      if (app.unsaved) throw new Error('残っています');
      return 'はい';
    }],
  ];
}
