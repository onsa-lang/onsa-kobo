// The one part of onsalang that runs on the audio thread: it takes the state of a flow into its next version
// (docs/design/onsalang.md). Its address is relative, because a worklet has no import map.
import type { StateMap } from '../compiler/protocol.ts';
// @ts-ignore: it comes with the compiler (compiler/build.mjs) and has no types.
import * as part from '../../../compiler/out/onsa_state.js';

export interface Place {
  memory: WebAssembly.Memory;
  state: number;
  bulk: number;
  id: string;
}

/** False: the map is not of these two, and nothing was written. */
export const moveState = part.moveState as (from: Place, to: Place, map: StateMap) => boolean;
