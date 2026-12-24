// The sums of the trial of the devices (KT-47): no browser in them, so that Node can test them.

/** Seconds of the click that goes out to be found again, and how loud it is. */
const CLICK = 0.001;
const LEVEL = 0.3;

/** One turn of a sine: short, and as much above zero as below, so that no part of the way swallows it. */
export function click(sampleRate: number): Float32Array {
  const long = Math.max(8, Math.round(CLICK * sampleRate));
  return Float32Array.from({ length: long }, (_, i) => LEVEL * Math.sin((2 * Math.PI * i) / long));
}

/**
 * Where the click begins in what came in, also when it came back upside down. `undefined` when nothing stands out:
 * the cable is not there, or the level is too low.
 */
export function findClick(heard: Float32Array, shape: Float32Array): number | undefined {
  let [best, at, all] = [0, 0, 0];
  const places = heard.length - shape.length;
  for (let i = 0; i <= places; i++) {
    let sum = 0;
    for (let k = 0; k < shape.length; k++) sum += heard[i + k]! * shape[k]!;
    const size = Math.abs(sum);
    all += size;
    if (size > best) [best, at] = [size, i];
  }
  // A hum or a hiss is about as big everywhere.
  return best > 0 && best > 8 * (all / (places + 1)) ? at : undefined;
}

export function middle(numbers: readonly number[]): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}

/** `真ん中 1.2 ms（0.9 〜 3.4）` */
export function spread(ms: readonly number[], unit = 'ms'): string {
  if (ms.length === 0) return '無し';
  return `真ん中 ${middle(ms).toFixed(1)} ${unit}（${Math.min(...ms).toFixed(1)} 〜 ${Math.max(...ms).toFixed(1)}、${ms.length} 回）`;
}

/** `-12.0 dB`. Full scale is 0. */
export const decibels = (peak: number): string => (peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dB` : '無音');
