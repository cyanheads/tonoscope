/**
 * @fileoverview Monophonic pitch detection for the "Sing" mode — the McLeod Pitch Method
 * (normalized square difference function, first strong key maximum, parabolic refinement).
 * Pure function over a sample buffer so it can be tested without a microphone.
 * @module audio/pitch-detector
 */

export interface PitchReading {
  readonly frequency: number;
  /** NSDF peak height, 0–1: how periodic the signal is. Voices sit around 0.8–0.98. */
  readonly clarity: number;
}

export interface PitchOptions {
  readonly minFrequency?: number;
  readonly maxFrequency?: number;
  /** Fraction of the highest key maximum a candidate must reach to be chosen. */
  readonly threshold?: number;
}

export function rootMeanSquare(buffer: Float32Array): number {
  let sum = 0;
  for (const sample of buffer) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, buffer.length));
}

function similarity(buffer: Float32Array, lag: number): number {
  let acf = 0;
  let energy = 0;
  for (let i = 0; i < buffer.length - lag; i += 1) {
    const a = buffer[i] ?? 0;
    const b = buffer[i + lag] ?? 0;
    acf += a * b;
    energy += a * a + b * b;
  }
  return energy > 0 ? (2 * acf) / energy : 0;
}

/** Find the first strong period at half rate, then refine it in the original samples. */
export function detectPitch(
  buffer: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchReading | null {
  const minFrequency = options.minFrequency ?? 65;
  const maxFrequency = options.maxFrequency ?? 1400;
  const threshold = options.threshold ?? 0.88;
  const half = new Float32Array(Math.floor(buffer.length / 2));
  const minLag = Math.max(2, Math.floor(sampleRate / (2 * maxFrequency)));
  const maxLag = Math.min(half.length - 2, Math.ceil(sampleRate / (2 * minFrequency)));
  if (maxLag <= minLag) return null;

  for (let i = 0; i < half.length; i += 1) {
    half[i] = ((buffer[2 * i] ?? 0) + (buffer[2 * i + 1] ?? 0)) * 0.5;
  }
  const nsdf = new Float32Array(maxLag + 2);
  for (let lag = 1; lag <= maxLag + 1; lag += 1) nsdf[lag] = similarity(half, lag);

  const peaks: number[] = [];
  let lag = 1;
  while (lag <= maxLag && (nsdf[lag] ?? 0) > 0) lag += 1;
  while (lag <= maxLag) {
    while (lag <= maxLag && (nsdf[lag] ?? 0) <= 0) lag += 1;
    let best = lag;
    while (lag <= maxLag && (nsdf[lag] ?? 0) > 0) {
      if ((nsdf[lag] ?? 0) > (nsdf[best] ?? 0)) best = lag;
      lag += 1;
    }
    if (best >= minLag && best <= maxLag && (nsdf[best] ?? 0) >= (nsdf[best + 1] ?? 0))
      peaks.push(best);
  }
  if (peaks.length === 0) return null;

  const highest = Math.max(...peaks.map((p) => nsdf[p] ?? 0));
  const chosen = peaks.find((p) => (nsdf[p] ?? 0) >= threshold * highest);
  if (chosen === undefined) return null;

  const center = chosen * 2;
  const y0 = similarity(buffer, center - 1);
  const y1 = similarity(buffer, center);
  const y2 = similarity(buffer, center + 1);
  const denominator = y0 - 2 * y1 + y2;
  if (denominator >= 0) return null;
  const shift = Math.max(-1, Math.min(1, (0.5 * (y0 - y2)) / denominator));
  const period = center + shift;
  const clarity = y1 - 0.25 * (y0 - y2) * shift;
  return { frequency: sampleRate / period, clarity: Math.min(1, clarity) };
}
