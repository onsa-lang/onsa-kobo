// The bar of the time: play, the head, where the song is, its tempo, its bars and its loop. All of it stands in
// `Transport`; this shows it and tells what a hand does.
import type { Transport } from '../window/transport.ts';
import { placeOf } from '../window/transport.ts';
import { TEMPO, UNITS } from '../project/song-file.ts';
import { h, put, set } from './dom.ts';
import { eachFrame } from './scope-view.ts';

/** `toggle`: plays, with a flow that sounds, or stops. */
export function transportView(time: Transport, toggle: () => void): HTMLElement {
  const play = h('button', { class: 'go', title: 'スペース、または ⌘⇧Enter / Ctrl+Shift+Enter', onclick: toggle });
  const place = h('output', { class: 'song-place', title: '小節．拍．16 分音符', 'aria-label': '今の位置' });
  const number = (props: Record<string, unknown>, write: (value: number) => void) => {
    const field: HTMLInputElement = h('input', { type: 'number', ...props, onchange: () => {
      write(field.valueAsNumber);
      // It may have been put into its range, or have been no number.
      update();
    } });
    return field;
  };
  const tempo = number({ class: 'tempo', ...TEMPO, step: 'any', 'aria-label': 'テンポ' }, (v) => time.setTempo(v));
  const count = number({ min: 1, max: 32, step: 1, 'aria-label': '一小節の拍の数' }, (v) => time.setMeter(v, time.meter[1]));
  const unit: HTMLSelectElement = h('select', { 'aria-label': '一拍の音符', onchange: () => time.setMeter(time.meter[0], Number(unit.value)) }, ...UNITS.map((u) => h('option', { value: u }, String(u))));
  const loop = h('input', { type: 'checkbox', onchange: () => time.setLoop({ on: loop.checked }) });
  // In bars, as the place is said: from the third one, four long.
  const from = number({ min: 1, step: 1, 'aria-label': 'くり返しの始めの小節' }, (v) => {
    const start = (Math.max(1, v) - 1) * time.bar;
    time.setLoop({ from: start, to: start + time.loop.to - time.loop.from });
  });
  const long = number({ min: 0.25, step: 'any', 'aria-label': 'くり返しの長さ（小節）' }, (v) => time.setLoop({ to: time.loop.from + v * time.bar }));
  const bars = (beats: number) => String(Number((beats / time.bar).toFixed(4)));

  let shown = '';
  const move = () => {
    const words = placeOf(time.beat, time.meter);
    if (words !== shown) put(place, shown = words);
  };
  const run = eachFrame(move);
  const update = () => {
    put(play, time.playing ? '■ 停止' : '▶ 再生');
    play.classList.toggle('on', time.playing);
    set(play, { 'aria-pressed': time.playing ? 'true' : 'false' });
    tempo.value = String(time.tempo);
    count.value = String(time.meter[0]);
    unit.value = String(time.meter[1]);
    loop.checked = time.loop.on;
    from.value = bars(time.loop.from + time.bar);
    long.value = bars(time.loop.to - time.loop.from);
    move();
    run(time.playing);
  };
  time.listen(update);
  update();
  return h('div', { class: 'transport', role: 'group', 'aria-label': '再生' },
    play, h('button', { title: '曲の頭へ戻る', 'aria-label': '頭へ', onclick: () => time.seek(0) }, '⏮'), place,
    h('label', {}, 'テンポ', tempo), h('span', { class: 'meter-of' }, count, '/', unit),
    h('label', { title: '選んだ小節の間をくり返す' }, loop, 'くり返し'), h('span', { class: 'loop-of' }, from, '小節目から', long, '小節'));
}
