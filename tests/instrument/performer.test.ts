/** tests/instrument/performer.test.ts — camera and note behavior across input handoffs. */
import { afterEach, expect, it, vi } from 'vitest';
import { Instrument } from '../../src/instrument/instrument.ts';
import { Performer } from '../../src/instrument/performer.ts';
import { OrbitCamera } from '../../src/view/orbit-camera.ts';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: true }));
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal(
    'HTMLCanvasElement',
    class extends EventTarget {
      setPointerCapture = vi.fn();
      getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    },
  );
  const stage = new HTMLCanvasElement();
  const instrument = new Instrument();
  const camera = new OrbitCamera();
  camera.spin = 0;
  new Performer(stage, instrument, camera, {
    now: () => 0,
    range: () => ({ low: 0, high: 21 }),
    started: () => true,
    onPlay: vi.fn(),
  });
  const touch = (type: string, pointerId: number, clientX: number) =>
    stage.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId,
        clientX,
        clientY: 100,
        button: 0,
        pointerType: 'touch',
      }),
    );
  const gesture = (type: string, scale: number) =>
    stage.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale }));
  return { touch, gesture, camera, instrument };
}

it('maps cumulative Safari gesture scale to camera zoom and suppresses page zoom', () => {
  const { gesture, camera } = setup();
  const initial = camera.range;
  expect(gesture('gesturestart', 1)).toBe(false);
  expect(gesture('gesturechange', 1.5)).toBe(false);
  gesture('gesturechange', 1.8);
  gesture('gestureend', 1.8);
  camera.update(10, 1.6);
  expect(camera.range).toBeCloseTo(initial / 1.8, 5);
});

it('counts a touch pinch only once and rebases the surviving pair without a jump', () => {
  const { touch, gesture, camera } = setup();
  const initial = camera.range;
  touch('pointerdown', 1, 100);
  touch('pointerdown', 2, 200);
  gesture('gesturestart', 1);
  touch('pointermove', 2, 225);
  gesture('gesturechange', 1.25);
  touch('pointerdown', 3, 600);
  const before = camera.update(10, 1.6);
  expect(camera.range).toBeCloseTo(initial / 1.25, 5);
  touch('pointerup', 1, 100);
  touch('pointermove', 3, 600);
  const after = camera.update(10, 1.6);
  expect(after.eye).toEqual(before.eye.map((value) => expect.closeTo(value, 5)));
  touch('pointermove', 3, 675);
  camera.update(10, 1.6);
  expect(camera.range).toBeCloseTo(initial / 1.5, 5);
});

const press = (type: 'keydown' | 'keyup', code: string, key = '') =>
  window.dispatchEvent(Object.assign(new Event(type), { code, key }));

it('accepts the same key immediately after hiding without a blur or keyup', () => {
  const { instrument } = setup();
  press('keydown', 'KeyZ');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(instrument.excitations(20)).toEqual([]);
  press('keydown', 'KeyZ');
  expect(instrument.soundingCount).toBe(1);
});

it('lets go of keys whose keyup macOS withheld while Command was down', () => {
  const { instrument } = setup();
  press('keydown', 'KeyZ');
  press('keydown', 'MetaLeft', 'Meta');
  expect(instrument.excitations(20)).toHaveLength(1);
  press('keyup', 'MetaLeft', 'Meta');
  expect(instrument.excitations(20)).toEqual([]);
  press('keydown', 'KeyZ');
  expect(instrument.soundingCount).toBe(1);
});
