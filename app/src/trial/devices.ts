// How Chrome shows the devices of this machine, before anything is built on it (KT-47, KT-48): `/devices`. A hand goes
// down the steps, and the page writes down what it saw as text to copy. It is no part of the app, and goes when the
// app has all of it.
import { h, put } from '../ui/dom.ts';
import type { FromEar, ToEar } from './ear.ts';
import { click, findClick } from '../audio/way.ts';
import { decibels, spread } from './measure.ts';

/** What Chrome has and the types of TypeScript do not say. */
type Outlet = AudioContext & { setSinkId?(id: string): Promise<void>; sinkId?: string };
type Settings = MediaTrackSettings & { latency?: number; voiceIsolation?: boolean };
type Range = { min?: number; max?: number };
type Capabilities = MediaTrackCapabilities & { channelCount?: Range; sampleRate?: Range; latency?: Range };

/** The browser is to change nothing of what comes in. */
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false } as MediaTrackConstraints;
/** More than any device has: the browser gives as many as it can. */
const MANY = 32;
const CLICKS = 5;

const root = document.getElementById('app')!;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ms = (seconds: number | undefined) => (seconds === undefined ? '不明' : `${(1000 * seconds).toFixed(1)} ms`);
/** A device that does not answer is not to hold up the ones after it. */
const within = <T>(work: Promise<T>, limit = 4000) => Promise.race([work, pause(limit).then(() => { throw new Error(`${limit / 1000} 秒待っても始まりません`); })]);
const words = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

// ---- what is written down ----

const report = new Map<string, string[]>();
const paper = h('pre', { style: 'user-select: text; white-space: pre-wrap; margin: 0; padding: 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); min-height: 6em' });
const remark = h('textarea', { rows: 3, style: 'width: 100%; font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 6px', oninput: () => show() });
const textOf = () => [
  ...[...report].map(([head, lines]) => `■ ${head}\n${lines.map((l) => `  ${l}`).join('\n')}`),
  ...(remark.value ? [`■ 気づいた事\n  ${remark.value.replaceAll('\n', '\n  ')}`] : []),
  navigator.userAgent,
].join('\n');
const show = () => put(paper, textOf());
/** Anew under this head. */
function write(head: string, ...lines: string[]): void {
  report.set(head, lines);
  show();
}
function add(head: string, line: string): void {
  write(head, ...(report.get(head) ?? []), line);
}

/** A button whose trouble is written down and not lost. */
function button(name: string, head: string, run: () => Promise<void> | void): HTMLButtonElement {
  const it: HTMLButtonElement = h('button', { onclick: async () => {
    it.disabled = true;
    try {
      await run();
    } catch (e) {
      add(head, `× ${name}: ${words(e)}`);
    }
    it.disabled = false;
  } }, name);
  return it;
}

// ---- 1: which devices there are ----

const SOUND = '音の機器';
let devices: MediaDeviceInfo[] = [];
const inlets = h('select', { 'aria-label': '入口' });
const outlets = h('select', { 'aria-label': '出口' });

async function look(): Promise<void> {
  const before = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.label !== '').length;
  const asked = performance.now();
  // The names are there only after this.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: RAW });
  const took = performance.now() - asked;
  for (const track of stream.getTracks()) track.stop();
  devices = await navigator.mediaDevices.enumerateDevices();
  const [ins, outs] = [devices.filter((d) => d.kind === 'audioinput'), devices.filter((d) => d.kind === 'audiooutput')];
  const lines = [`許可の前に名前が見えた数 ${before}、許可まで ${took.toFixed(0)} ms`];
  for (const d of ins) {
    const { channelCount, sampleRate, latency } = ((d as InputDeviceInfo).getCapabilities?.() ?? {}) as Capabilities;
    lines.push(`入口「${d.label}」: チャンネル ${range(channelCount)}、レート ${range(sampleRate)}、遅れ ${range(latency)}`);
  }
  for (const d of outs) {
    try {
      lines.push(`出口「${d.label}」: ${await outletOf(d.deviceId)}`);
    } catch (e) {
      lines.push(`出口「${d.label}」: × ${words(e)}`);
    }
  }
  write(SOUND, ...lines);
  for (const [choice, list] of [[inlets, ins], [outlets, outs]] as const) {
    const was = choice.value;
    put(choice, ...list.map((d) => h('option', { value: d.deviceId, selected: d.deviceId === was }, d.label || d.deviceId)));
  }
}

const range = (r: Range | undefined) => (r ? `${r.min ?? '?'} 〜 ${r.max ?? '?'}` : '不明');
const sinkOf = (id: string) => (id === 'default' ? '' : id);

async function outletOf(id: string): Promise<string> {
  const context = new AudioContext({ latencyHint: 'interactive', sinkId: sinkOf(id) } as AudioContextOptions);
  try {
    await within(context.resume());
    // The latency of the output is known only after it has run for a while.
    await pause(400);
    const { sampleRate, baseLatency, outputLatency, destination } = context;
    return `maxChannelCount ${destination.maxChannelCount}、レート ${sampleRate}、遅れ ${ms(baseLatency)} + ${ms(outputLatency)}`;
  } finally {
    void context.close();
  }
}

// ---- 2: one of each, connected. Nothing goes out by itself ----

const OPEN = 'つないだ機器';
interface Open {
  context: Outlet;
  ear: AudioWorkletNode;
  track: MediaStreamTrack;
  outs: number;
  since: number;
}
let open: Open | undefined;
let peaks: number[] = [];
let heard: ((sides: Float32Array[]) => void) | undefined;
/** Hears the peaks of each tenth of a second. */
let tally: ((peaks: number[]) => void) | undefined;
const meters = h('div', { style: 'font: 13px/1.6 var(--mono); white-space: pre' }, 'まだつないでいません');

async function connect(): Promise<void> {
  if (!inlets.value) throw new Error('先に「音の機器を見る」を押してください');
  await disconnect();
  const nameOf = (choice: HTMLSelectElement) => choice.selectedOptions[0]?.textContent ?? '';
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...RAW, deviceId: { exact: inlets.value }, channelCount: { ideal: MANY } } });
  const track = stream.getAudioTracks()[0]!;
  const context: Outlet = new AudioContext({ latencyHint: 'interactive' });
  await context.audioWorklet.addModule(new URL('./ear.ts', import.meta.url));
  const first = context.sampleRate;
  // As the app would do it: the context is there already, and the outlet is changed under it.
  if (!context.setSinkId) throw new Error('このブラウザは出口を選べません');
  await within(context.setSinkId(sinkOf(outlets.value)));
  await within(context.resume());
  const { destination } = context;
  const outs = destination.maxChannelCount;
  // The first two are what the app has now. All of them are wanted for the numbers of the outlets.
  let wide = `${outs}`;
  try {
    destination.channelCount = outs;
    destination.channelInterpretation = 'discrete';
  } catch (e) {
    wide = `${outs} にできない（${words(e)}）`;
  }
  const source = context.createMediaStreamSource(stream);
  const ear = new AudioWorkletNode(context, 'trial-ear', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [Math.max(1, Math.min(32, destination.channelCount))] });
  ear.port.onmessage = ({ data }: MessageEvent<FromEar>) => {
    if (data.type === 'heard') return heard?.(data.sides);
    peaks = data.peaks;
    tally?.(peaks);
    draw();
  };
  source.connect(ear).connect(destination);
  open = { context, ear, track, outs: destination.channelCount, since: performance.now() };
  const settings = track.getSettings() as Settings;
  const onOff = (v: unknown) => (v === undefined ? '不明' : v ? '入っている' : '切れた');
  await pause(500);
  write(OPEN,
    `入口「${nameOf(inlets)}」、出口「${nameOf(outlets)}」`,
    `来たチャンネル: ${peaks.length}（track は ${settings.channelCount ?? '不明'}、source は ${source.channelCount}）`,
    `手入れ: エコー除去 ${onOff(settings.echoCancellation)}、雑音の抑え ${onOff(settings.noiseSuppression)}、音量の自動 ${onOff(settings.autoGainControl)}、声の抜き出し ${onOff(settings.voiceIsolation)}`,
    `レート: 音の時計 ${context.sampleRate}（出口を替える前 ${first}）、入口 ${settings.sampleRate ?? '不明'}`,
    `入口の遅れ（ブラウザの申告） ${ms(settings.latency)}、出口 ${ms(context.baseLatency)} + ${ms(context.outputLatency)}`,
    `出口の数: maxChannelCount ${outs}、広げた数 ${wide}`);
  const note = (what: string) => { if (open?.track === track) add(EVENTS, `${stamp()} ${what}`); };
  for (const name of ['ended', 'mute', 'unmute']) track.addEventListener(name, () => note(`入口の ${name}`));
  for (const name of ['statechange', 'sinkchange', 'error']) context.addEventListener(name, () => note(`音の時計の ${name}（${context.state}）`));
}

async function disconnect(): Promise<void> {
  const was = open;
  open = undefined;
  was?.track.stop();
  await was?.context.close();
  peaks = [];
  draw();
}

function draw(): void {
  put(meters, open ? peaks.map((p, i) => {
    const bars = Math.max(0, Math.min(40, Math.round((20 * Math.log10(p || 1e-9) + 80) / 2)));
    return `来た ${String(i + 1).padStart(2)} |${'#'.repeat(bars).padEnd(40)}| ${decibels(p)}`;
  }).join('\n') || '音が来ていません' : 'つないでいません');
}

function need(): Open {
  if (!open) throw new Error('先に「つなぐ」を押してください');
  return open;
}

// ---- 3: which input of the device comes where ----

const PLACES = '入力の番号';
async function listen(name: string): Promise<void> {
  need();
  const most: number[] = [];
  tally = (now) => now.forEach((p, i) => { most[i] = Math.max(most[i] ?? 0, p); });
  await pause(2000);
  tally = undefined;
  add(PLACES, `${name}: ${most.map((p, i) => `来た ${i + 1} に ${decibels(p)}`).join('、') || '何も来ない'}`);
}

// ---- 4: which number goes out where ----

const OUTS = '出口の番号';
async function sounds(): Promise<void> {
  const { ear, outs } = need();
  write(OUTS, `1 から ${outs} まで、順に 0.5 秒ずつ鳴らした（聞こえた所を「気づいた事」に）`);
  for (let channel = 0; channel < outs; channel++) {
    ear.port.postMessage({ type: 'tone', channel } satisfies ToEar);
    await pause(1000);
  }
}

// ---- 5: how long the way there and back is ----

const WAY = '出てから入るまで';
const from = h('input', { type: 'number', min: 1, value: 1, style: 'width: 5em', 'aria-label': '出口の番号' });
async function way(): Promise<void> {
  const { ear, context } = need();
  const shape = click(context.sampleRate);
  const channel = Math.max(1, from.valueAsNumber || 1) - 1;
  const found = new Map<number, number[]>();
  for (let i = 0; i < CLICKS; i++) {
    const sides = await new Promise<Float32Array[]>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('音の計算が止まっています')), 3000);
      heard = (all) => { clearTimeout(late); resolve(all); };
      ear.port.postMessage({ type: 'click', channel } satisfies ToEar);
    });
    sides.forEach((side, c) => {
      const at = findClick(side, shape);
      if (at !== undefined) found.set(c, [...(found.get(c) ?? []), 1000 * at / context.sampleRate]);
    });
    await pause(100);
  }
  heard = undefined;
  add(WAY, `出口 ${channel + 1} から: ${[...found].map(([c, all]) => `来た ${c + 1} に ${spread(all)}`).join('、') || '戻って来ない（ケーブルと音量を見てください）'}`);
}

// ---- 6: a device that goes and comes back ----

const EVENTS = '抜き差し';
const stamp = () => `${((performance.now() - (open?.since ?? performance.now())) / 1000).toFixed(1)} 秒`;
navigator.mediaDevices?.addEventListener('devicechange', async () => {
  const was = open;
  const all = await navigator.mediaDevices.enumerateDevices();
  const names = (list: MediaDeviceInfo[]) => new Set(list.filter((d) => d.kind !== 'videoinput').map((d) => `${d.kind === 'audioinput' ? '入口' : '出口'}「${d.label}」`));
  const [old, now] = [names(devices), names(all)];
  devices = all;
  add(EVENTS, `${stamp()} 機器が変わった。無くなった: ${[...old].filter((n) => !now.has(n)).join('、') || '無し'}。増えた: ${[...now].filter((n) => !old.has(n)).join('、') || '無し'}`);
  if (!was) return;
  const before = was.context.currentTime;
  await pause(1000);
  add(EVENTS, `${stamp()} その 1 秒後: 音の時計は ${was.context.state}、${(was.context.currentTime - before).toFixed(2)} 秒進んだ。入口は ${was.track.readyState}${was.track.muted ? '（mute）' : ''}。sinkId は${was.context.sinkId ? '選んだ物のまま' : '既定'}`);
});

// ---- 7: MIDI ----

const KEYS = 'MIDI';
let access: MIDIAccess | undefined;
async function midi(): Promise<void> {
  const asked = performance.now();
  access ??= await navigator.requestMIDIAccess();
  const ports = () => [...access!.inputs.values()].map((p) => `「${p.name}」（作った所 ${p.manufacturer || '不明'}、${p.state}）`);
  const head = [`許可まで ${(performance.now() - asked).toFixed(0)} ms`, `入口 ${ports().join('、') || '無し'}`];
  const changes: string[] = [];
  const waits: number[] = [];
  const kinds = new Map<string, number>();
  let [last, stamps] = ['', new Set<number>()];
  const told = () => write(KEYS, ...head, ...changes,
    `届いた物 ${waits.length} 個: ${[...kinds].map(([k, n]) => `${k} ${n}`).join('、') || '無し'}`,
    `機器の時刻からページに届くまで ${spread(waits)}、時刻の違い ${stamps.size} 通り`, `最後の物 ${last || '無し'}`);
  const attach = () => {
    for (const port of access!.inputs.values()) port.onmidimessage = (e) => {
      const data = [...(e.data ?? [])];
      const status = data[0] ?? 0;
      const kind = status >= 0xf0 ? `仕組みの物 ${status.toString(16)}` : NAMES[status >> 4] ?? status.toString(16);
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      // Clocks and signs of life come all the time, and say nothing of the keys.
      if (status >= 0xf0) return;
      waits.push(performance.now() - e.timeStamp);
      stamps.add(e.timeStamp);
      last = `${port.name}: ${data.map((b) => b.toString(16).padStart(2, '0')).join(' ')}`;
      told();
    };
  };
  attach();
  const since = performance.now();
  access.onstatechange = (e) => {
    const port = e.port;
    if (port?.type !== 'input') return;
    changes.push(`${((performance.now() - since) / 1000).toFixed(1)} 秒 「${port.name}」が ${port.state}・${port.connection}`);
    attach();
    told();
  };
  told();
}
const NAMES: Record<number, string> = { 8: '離す', 9: '押す', 10: '鍵ごとの圧', 11: 'つまみ', 12: '音色', 13: '圧', 14: 'ベンド' };

// ---- 8: the clock of the page against that of the sound, by which a key is put at its sample ----

const CLOCKS = '二つの時計';
async function clocks(): Promise<void> {
  const { context } = need();
  const [apart, ahead]: [number[], number[]] = [[], []];
  for (let i = 0; i < 250; i++) {
    const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp();
    const now = performance.now();
    apart.push(performanceTime - 1000 * contextTime);
    ahead.push(1000 * context.currentTime - (now - apart.at(-1)!));
    await pause(20);
  }
  const base = apart[0]!;
  write(CLOCKS, `5 秒の間のずれの動き ${spread(apart.map((v) => v - base))}`, `計算している所は、聞こえている所より ${spread(ahead)} 先`);
}

// ---- the page ----

const step = (title: string, text: string, ...parts: (Node | string)[]) => h('section', { style: 'display: grid; gap: 6px; justify-items: start' }, h('h2', {}, title), h('p', { class: 'note' }, text), ...parts);
const row = (...parts: (Node | string)[]) => h('div', { style: 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center' }, ...parts);
const copy: HTMLButtonElement = h('button', { class: 'play', onclick: async () => {
  await navigator.clipboard.writeText(textOf());
  put(copy, 'コピーしました');
} }, '結果をコピー');

root.style.cssText = 'display: block; height: auto; max-width: 860px; margin: 0 auto; padding: 20px 16px 80px';
document.title = '機器の見え方の試し — Onsa Kobo';
put(root, h('div', { style: 'display: grid; gap: 22px' },
  h('h1', {}, '機器の見え方の試し'),
  h('p', {}, 'オーディオインターフェースと MIDI の鍵盤をつないで、上から順に押してください。入った音は、どこにも出しません。音が出るのは 4 と 5 だけで、小さな音です。飛ばした所があっても構いません。'),
  step('1 機器を見る', 'マイクの許可を聞かれます。', button('音の機器を見る', SOUND, look)),
  step('2 つなぐ', '入口と出口に、オーディオインターフェースを選んでください。', row('入口', inlets, '出口', outlets, button('つなぐ', OPEN, connect), button('外す', OPEN, disconnect)), meters),
  step('3 入力の番号', '一つの端子だけに音を入れながら、その番号を押してください。2 秒聞きます。端子が二つなら 1 と 2 だけで足ります。',
    row(button('何も入れない', PLACES, () => listen('何も入れない')), ...[1, 2, 3, 4].map((n) => button(`端子 ${n}`, PLACES, () => listen(`端子 ${n} だけ`))))),
  step('4 出口の番号', '音が出ます。1 番の出口から順に、短い音が一つずつ鳴ります。どこから聞こえたかを、下の「気づいた事」に書いてください。', button('順に鳴らす', OUTS, sounds)),
  step('5 出てから入るまでの遅れ', `音が出ます。ヘッドホンを外してから、出口の端子と入力の端子をケーブルでつないで押してください。無ければ飛ばして構いません。短い音が ${CLICKS} 回出ます。`, row('出口', from, '番から', button('遅れを測る', WAY, way))),
  step('6 抜き差し', 'つないだまま、オーディオインターフェースの USB を抜き、5 秒待って挿し直してください。起きた事が下に出ます。'),
  step('7 MIDI', '許可を聞かれます。押した後に、鍵盤をいろいろな速さで 20 回ほど弾き、つまみがあれば回し、最後に USB を抜いて挿し直し、もう一度弾いてください。', button('MIDI の機器を見る', KEYS, midi)),
  step('8 二つの時計', '5 秒かかります。6 で機器を抜いた後なら、先に 2 の「つなぐ」をもう一度押してください。', button('時計を比べる', CLOCKS, clocks)),
  h('section', { style: 'display: grid; gap: 8px' }, h('h2', {}, '気づいた事'), remark, row(h('h2', {}, '結果'), copy), paper)));
show();
