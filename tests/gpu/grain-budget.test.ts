/** tests/gpu/grain-budget.test.ts — simulated frame cadence and queue completion. */
import { afterEach, expect, it, vi } from 'vitest';
import { GrainBudget } from '../../src/gpu/grain-budget.ts';

afterEach(() => vi.restoreAllMocks());

async function runFrames(fps: number, latencyMs: number) {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const budget = new GrainBudget();
  const queue = {
    onSubmittedWorkDone: vi.fn(async () => {
      now += latencyMs;
      return undefined;
    }),
  };
  let reductions = 0;
  for (let frame = 0; frame < fps * 2; frame++) {
    now = (frame * 1000) / fps;
    if (budget.shouldReduce(1 / fps, queue)) reductions++;
    await Promise.resolve();
  }
  return { reductions, probes: queue.onSubmittedWorkDone.mock.calls.length };
}

it('keeps full detail at a 30 Hz cap when submissions finish quickly', async () => {
  const { reductions, probes } = await runFrames(30, 8);
  expect(reductions).toBe(0);
  expect(probes).toBeGreaterThan(0);
  expect(probes).toBeLessThanOrEqual(8);
});

it('reduces detail on sustained GPU pressure and never probes at 60 Hz', async () => {
  expect((await runFrames(30, 31)).reductions).toBe(1);
  expect(await runFrames(60, 12)).toEqual({ reductions: 0, probes: 0 });
});

it('keeps at most one outstanding probe and ignores a completion after hiding', async () => {
  const budget = new GrainBudget();
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const pending = Promise.withResolvers<undefined>();
  const queue = {
    onSubmittedWorkDone: vi
      .fn(async () => {
        now += 32;
        return undefined;
      })
      .mockImplementationOnce(() => pending.promise),
  };
  for (let i = 0; i < 90; i++) expect(budget.shouldReduce(1 / 30, queue)).toBe(false);
  expect(queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
  budget.reset();
  now += 5000;
  pending.resolve(undefined);
  await pending.promise;
  for (let i = 0; i < 48; i++) {
    expect(budget.shouldReduce(1 / 30, queue)).toBe(false);
    await Promise.resolve();
  }
  expect(budget.shouldReduce(1 / 30, queue)).toBe(true);
});
