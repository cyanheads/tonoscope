/** tests/audio/glass-voice.test.ts — how long a voice stays in the audio graph. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GlassVoice } from '../../src/audio/glass-voice.ts';

const param = () => ({
  setValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(),
  setTargetAtTime: vi.fn(),
  cancelScheduledValues: vi.fn(),
});

/** Stands in for every Web Audio node a voice builds. */
class FakeNode extends EventTarget {
  gain = param();
  frequency = param();
  connect = <T>(next: T): T => next;
  disconnect = vi.fn();
}

let oscillators: FakeOscillator[] = [];
class FakeOscillator extends FakeNode {
  stopsAt = Number.POSITIVE_INFINITY;
  constructor() {
    super();
    oscillators.push(this);
  }
  start = vi.fn();
  stop = (at: number) => {
    this.stopsAt = at;
  };
}

/** A D3, the lowest note, whose struck partials ring longest, on a clock the test turns. */
function strike(bowed: boolean) {
  const clock = { currentTime: 0 };
  const voice = new GlassVoice(clock as AudioContext, {} as AudioNode, {
    frequency: 146.83,
    velocity: 0.8,
    pan: 0,
    bowed,
  });
  const advanceTo = (time: number) => {
    clock.currentTime = time;
    const due = oscillators.filter((osc) => osc.stopsAt <= time);
    oscillators = oscillators.filter((osc) => osc.stopsAt > time);
    for (const osc of due) osc.dispatchEvent(new Event('ended'));
  };
  return { voice, advanceTo };
}

beforeEach(() => {
  oscillators = [];
  for (const node of ['Gain', 'BiquadFilter', 'StereoPanner'])
    vi.stubGlobal(`${node}Node`, FakeNode);
  vi.stubGlobal('OscillatorNode', FakeOscillator);
});
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('rings out after a tap until its last partial (bowed: %s)', (bowed) => {
  const { voice, advanceTo } = strike(bowed);
  advanceTo(0.1);
  voice.release();
  advanceTo(15);
  expect(voice.ended).toBe(false);
  advanceTo(25);
  expect(voice.ended).toBe(true);
});

it('sustains while held, then goes once the bow has faded', () => {
  const { voice, advanceTo } = strike(true);
  advanceTo(60);
  expect(voice.released).toBe(false);
  voice.release();
  advanceTo(63);
  expect(voice.ended).toBe(false);
  advanceTo(64);
  expect(voice.ended).toBe(true);
});

it('is gone within a fifth of a second when stolen', () => {
  const { voice, advanceTo } = strike(true);
  advanceTo(1);
  voice.steal();
  expect(voice.released).toBe(true);
  advanceTo(1.2);
  expect(voice.ended).toBe(true);
});
