/** tests/audio/microphone.test.ts — capture ownership when Web Audio setup fails. */
import { afterEach, expect, it, vi } from 'vitest';
import { Microphone } from '../../src/audio/microphone.ts';

afterEach(() => vi.unstubAllGlobals());

it('stops every acquired track if the audio graph cannot be built', async () => {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) },
  });
  vi.stubGlobal(
    'MediaStreamAudioSourceNode',
    class {
      constructor() {
        throw new DOMException('Closed context', 'InvalidStateError');
      }
    },
  );
  vi.stubGlobal('AudioContext', class {});
  expect(await Microphone.open(new AudioContext())).toMatchObject({
    ok: false,
    reason: 'unavailable',
  });
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
});
