// Words for what the trial of the devices has measured (KT-47).
import { middle } from '../audio/way.ts';

/** `真ん中 1.2 ms（0.9 〜 3.4）` */
export function spread(ms: readonly number[], unit = 'ms'): string {
  if (ms.length === 0) return '無し';
  return `真ん中 ${middle(ms).toFixed(1)} ${unit}（${Math.min(...ms).toFixed(1)} 〜 ${Math.max(...ms).toFixed(1)}、${ms.length} 回）`;
}

/** `-12.0 dB`. Full scale is 0. */
export const decibels = (peak: number): string => (peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dB` : '無音');
