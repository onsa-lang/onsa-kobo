// The devices in the bar of the page: a switch for what comes in, how loud it is, and a sheet in which each device is
// chosen (KT-47, KT-48). What is chosen stands in `SoundDesk` and `MidiDesk`; this shows it and tells what a hand does.
import { heightOf } from '../audio/scope.ts';
import type { Device } from '../host/host.ts';
import type { MidiDesk } from '../window/midi-desk.ts';
import type { SoundDesk } from '../window/sound-desk.ts';
import { h, put, set } from './dom.ts';
import { eachFrame } from './scope-view.ts';

/** Milliseconds for which the light of a device stays on. */
const LIT = 120;

export interface DevicesView {
  element: HTMLElement;
  /** Other flows are on the screen, or have other inputs. */
  update(): void;
}

/** `inputs`: those that take keys, of the flows on the screen. */
export function devicesView(sound: SoundDesk, midi: MidiDesk, inputs: () => { flow: string; name: string; input: string }[]): DevicesView {
  const incoming = incomingView(sound);
  const open = h('button', { class: 'choose', 'aria-expanded': 'false', title: 'オーディオインターフェースと MIDI の機器を選ぶ', onclick: () => show(!shown) }, '機器');
  let shown = false;
  const ways = h('p', { class: 'note' });
  const measure = h('button', { title: '短い音を 3 回出し、入力に戻るまでを測る。スピーカーとマイクか、ケーブルでつないだ出口と入力で測れる', onclick: () => void sound.measure() }, '本当の遅れを測る');
  const measured = h('span', { role: 'status' });

  const outlet = choiceOf('出口', (d) => void sound.chooseOutlet(d));
  const inlet = choiceOf('入口', (d) => sound.chooseInlet(d));
  const names = h('button', { onclick: () => void sound.permit() }, '機器の名前を見る');
  const whyNames = h('p', { class: 'note' }, names, ' ブラウザは、マイクを許可するまで、機器の名前を見せません。聞かれたら許可してください。音はまだ入りません。');
  const side = (label: string, which: 0 | 1) => h('select', { 'aria-label': `${label}を出す番号`, onchange: () => {
    const at = [...sound.sides] as [number, number];
    at[which] = Number(sides[which].value);
    sound.setSides(...at);
  } });
  const sides = [side('左', 0), side('右', 1)] as const;
  const numbers = h('label', { class: 'sides' }, '左は ', sides[0], ' 番、右は ', sides[1], ' 番へ');

  const begin = h('button', { onclick: () => void midi.start() }, 'MIDI の機器を使う');
  const trouble = h('p', { class: 'bad' });
  const ports = h('ul', {});
  const steady = h('input', { type: 'checkbox', onchange: () => midi.setSteady(steady.checked) });
  const even = h('label', { title: '鍵が届くまでの時間は、一回ごとに少し違います。一番遅い物に合わせて待つと、リズムが揺れません。切ると、待たずにすぐ鳴らします' }, steady, '弾いた間隔をそろえる（数ミリ秒待つ）');

  const sheet = h('section', { class: 'device-sheet', 'aria-label': '機器', hidden: true, onkeydown: (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    show(false);
    open.focus();
  } },
    h('h3', {}, '音'), whyNames, row('出口', outlet.element), numbers, row('入口', inlet.element), ways, h('div', { class: 'way' }, measure, measured),
    h('h3', {}, 'MIDI'), begin, trouble, ports, even);
  const element = h('div', { class: 'devices' }, incoming.element, open, sheet);

  const outside = (e: Event) => { if (!element.contains(e.target as Node)) show(false); };
  function show(on: boolean): void {
    if (on === shown) return;
    shown = on;
    set(sheet, { hidden: !on });
    set(open, { 'aria-expanded': on ? 'true' : 'false' });
    if (on) {
      document.addEventListener('pointerdown', outside);
      void sound.look();
      // The press lets the page sound, and only then it is known how many outlets there are.
      void sound.ready().catch(() => {});
    } else document.removeEventListener('pointerdown', outside);
  }

  const drawSound = () => {
    set(whyNames, { hidden: sound.known });
    outlet.draw(sound.outlets, sound.outlet, sound.known);
    inlet.draw(sound.inlets, sound.entrance, sound.known);
    const count = Math.max(2, sound.output?.outlets ?? 2);
    set(numbers, { hidden: count <= 2 });
    sides.forEach((choice, i) => {
      if (choice.options.length !== count) put(choice, ...Array.from({ length: count }, (_, n) => h('option', { value: n }, String(n + 1))));
      choice.value = String(Math.min(count - 1, sound.sides[i]!));
    });
    put(ways, wordsOf(sound));
    set(measure, { disabled: !sound.inlet || sound.measuring });
    const { way } = sound;
    put(measured, sound.measuring ? '測っています。短い音が出ます' : way === 'lost' ? '音が戻って来ません。音量と、入力の大きさを見てください' : way !== undefined ? `出てから入るまで ${(1000 * way).toFixed(1)} ms` : !sound.inlet && '「入力を入れる」を押すと測れます');
  };
  const drawMidi = () => {
    set(begin, { hidden: midi.open });
    put(trouble, midi.trouble ?? '');
    set(trouble, { hidden: midi.trouble === undefined });
    steady.checked = midi.steady;
    for (const part of [ports, even]) set(part, { hidden: !midi.open });
    put(ports, ...(midi.ports.length > 0 ? midi.ports.map((port) => portView(port, midi, inputs())) : [h('li', { class: 'note' }, 'MIDI の機器がつながっていません。つなぐと、ここに出ます')]));
  };
  sound.listen(drawSound);
  midi.listen(drawMidi);
  drawSound();
  drawMidi();

  const dark = new Map<string, ReturnType<typeof setTimeout>>();
  midi.lit = (id) => {
    if (!shown) return;
    const light = [...ports.querySelectorAll<HTMLElement>('.light')].find((l) => l.dataset['port'] === id);
    light?.classList.add('on');
    clearTimeout(dark.get(id));
    dark.set(id, setTimeout(() => light?.classList.remove('on'), LIT));
  };
  let drawn = '';
  return {
    element,
    update() {
      // An open list on the screen would shut if it were made again.
      const now = JSON.stringify(inputs());
      if (now === drawn) return;
      drawn = now;
      drawMidi();
    },
  };
}

const row = (label: string, choice: HTMLElement) => h('label', { class: 'row' }, h('span', {}, label), choice);

/** A list of devices. The first one is that of the system, whichever that is. */
function choiceOf(label: string, choose: (device: Device | undefined) => void) {
  let all: readonly Device[] = [];
  const element: HTMLSelectElement = h('select', { 'aria-label': label, onchange: () => choose(all.find((d) => d.id === element.value)) });
  return {
    element,
    draw(devices: readonly Device[], chosen: Device | undefined, known: boolean) {
      const there = chosen && devices.some((d) => d.id === chosen.id);
      all = chosen && !there ? [...devices, chosen] : devices;
      put(element, h('option', { value: '' }, 'パソコンの既定'), ...all.map((d) => h('option', { value: d.id }, d === chosen && !there ? `${d.name}（${known ? 'つながっていません' : '許可がまだありません'}）` : d.name)));
      element.value = chosen?.id ?? '';
    },
  };
}

function wordsOf({ output, inlet }: SoundDesk): string {
  const ms = (s: number) => `${Math.round(1000 * s)} ms`;
  if (!output) return '';
  const out = `${output.sampleRate / 1000} kHz、出口の遅れ ${ms(output.latency)}`;
  return inlet ? `${out}、入口の遅れ ${inlet.latency === undefined ? '不明' : ms(inlet.latency)}（どちらもブラウザの申告で、本当はもっと長い事があります）` : out;
}

function portView(port: Device, midi: MidiDesk, inputs: { flow: string; name: string; input: string }[]): HTMLElement {
  const aim = midi.aim(port);
  const key = (flow: string, input: string) => `${flow} ${input}`;
  const now = typeof aim === 'string' ? aim : key(aim.flow, aim.input);
  const fixed = inputs.map(({ flow, name, input }) => ({ value: key(flow, input), words: `いつも ${name} の ${input}`, aim: { flow, input } }));
  if (typeof aim !== 'string' && !fixed.some((f) => f.value === now)) fixed.push({ value: now, words: `いつも ${aim.flow} の ${aim.input}（開いていません）`, aim });
  const choice: HTMLSelectElement = h('select', { 'aria-label': `${port.name} の送り先`, onchange: () => midi.setAim(port, fixed.find((f) => f.value === choice.value)?.aim ?? (choice.value as 'front' | 'none')) },
    h('option', { value: 'front' }, '手前のウィンドウ'), ...fixed.map((f) => h('option', { value: f.value }, f.words)), h('option', { value: 'none' }, '使わない'));
  choice.value = now;
  return h('li', { class: 'row' }, h('span', {}, h('i', { class: 'light', 'data-port': port.id, 'aria-hidden': 'true' }), port.name), choice);
}

/** The switch, and a bar for each side that comes in. */
export function incomingView(sound: SoundDesk): { element: HTMLElement } {
  const turn = h('button', { class: 'let-in', onclick: () => (sound.inlet || sound.opening ? sound.close() : void sound.open()) });
  const bars = h('span', { class: 'bars', role: 'meter', 'aria-label': '入る音の大きさ' });
  const run = eachFrame(() => {
    const all = sound.incoming;
    if (bars.children.length !== all.length) put(bars, ...all.map(() => h('i', {}, h('b'))));
    all.forEach((most, i) => { (bars.children[i]!.firstChild as HTMLElement).style.transform = `scaleX(${heightOf(most).toFixed(3)})`; });
  });
  const draw = () => {
    const on = sound.inlet !== undefined;
    put(turn, on ? '● 入力を切る' : sound.opening ? '入力を待っています' : '入力を入れる');
    turn.classList.toggle('on', on);
    set(turn, { 'aria-pressed': on ? 'true' : 'false', title: on ? 'マイクや楽器の音を、すぐに切る' : 'マイクや楽器の音を、flow が聞けるようにする。スピーカーの近くのマイクは、ハウリングすることがあります' });
    if (!on) put(bars);
    run(on);
  };
  sound.listen(draw);
  draw();
  return { element: h('span', { class: 'incoming meter' }, turn, bars) };
}
