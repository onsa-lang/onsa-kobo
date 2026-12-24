// Where a hand has jumped from, to go back there.

export interface Step {
  path: string;
  at: number;
}

const MOST = 100;

export class Trail {
  #steps: Step[] = [];

  leave(step: Step): void {
    this.#steps.push(step);
    if (this.#steps.length > MOST) this.#steps.shift();
  }

  /** The last one that is still `there`. */
  back(there: (step: Step) => boolean): Step | undefined {
    for (;;) {
      const step = this.#steps.pop();
      if (!step || there(step)) return step;
    }
  }
}
