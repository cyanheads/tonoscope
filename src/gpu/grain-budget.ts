/** src/gpu/grain-budget.ts — distinguish a busy GPU from a browser pacing frames at 30 Hz. */

const FRAME_BUDGET = 1 / 38;
const PROBE_INTERVAL = 0.25;

/** Sample queue latency only during slow frames. Never wait for the GPU in the render loop. */
export class GrainBudget {
  private slowSeconds = 0;
  private busySamples = 0;
  private pending: Promise<void> | null = null;

  /** Discard stale samples when the page is hidden or after a reduction. */
  reset(): void {
    this.slowSeconds = 0;
    this.busySamples = 0;
    this.pending = null;
  }

  /** Called just after submission. Six slow samples span at least 1.5 seconds. */
  shouldReduce(dt: number, queue: Pick<GPUQueue, 'onSubmittedWorkDone'>): boolean {
    if (dt <= FRAME_BUDGET) {
      this.slowSeconds = Math.max(0, this.slowSeconds - dt);
      if (this.slowSeconds === 0) this.busySamples = 0;
      return false;
    }
    if (this.busySamples >= 6) {
      this.reset();
      return true;
    }
    this.slowSeconds += dt;
    if (this.pending || this.slowSeconds < PROBE_INTERVAL) return false;
    this.slowSeconds = 0;
    const startMs = performance.now();
    const probe = queue.onSubmittedWorkDone().then(
      () => {
        if (this.pending !== probe) return;
        this.pending = null;
        this.busySamples =
          performance.now() - startMs > FRAME_BUDGET * 1000 ? this.busySamples + 1 : 0;
      },
      () => {
        // Device loss has its own UI. A failed probe tells us nothing about throughput.
        if (this.pending === probe) this.reset();
      },
    );
    this.pending = probe;
    return false;
  }
}
