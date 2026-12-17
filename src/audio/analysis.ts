import { round, worst, type Status } from '../diagnostics/stats';

export const SWEEP_HZ = [250, 500, 1000, 2000, 4000] as const;

/** Timeline: silence for the noise floor, then one tone per slot. Windows are 300 ms so every sweep frequency spans whole cycles. */
export const SWEEP_PLAN = { leadMs: 500, slotMs: 1000, toneMs: 700, windowStartMs: 300, windowEndMs: 600, noiseStartMs: 100, noiseEndMs: 450, tailMs: 300 } as const;
export const AUDIO_THRESHOLDS = { passLevelDbfs: -45, passSnrDb: 20, warnLevelDbfs: -60, warnSnrDb: 10 } as const;
export const DB_FLOOR = -120;

export interface ToneResult { hz: number; levelDbfs: number; noiseDbfs: number; snrDb: number; status: Status; note?: string }

export interface AudioResult {
  source: 'generated' | 'device';
  sampleRate: number;
  durationMs: number;
  noiseFloorDbfs: number;
  tones: ToneResult[];
  overall: Status;
  thresholds: typeof AUDIO_THRESHOLDS;
}

export function sweepDurationMs(hz: readonly number[] = SWEEP_HZ): number {
  return SWEEP_PLAN.leadMs + hz.length * SWEEP_PLAN.slotMs + SWEEP_PLAN.tailMs;
}

/** Peak amplitude of the sinusoid at targetHz (full-scale sine = 1.0). */
export function goertzelAmplitude(samples: Float32Array, start: number, end: number, sampleRate: number, targetHz: number): number {
  const n = end - start;

  if (n <= 0) return 0;
  const coeff = 2 * Math.cos((2 * Math.PI * targetHz) / sampleRate);
  let q1 = 0, q2 = 0;

  for (let i = start; i < end; i++) {
    const q0 = coeff * q1 - q2 + samples[i]!;
    q2 = q1; q1 = q0;
  }

  return (2 * Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - coeff * q1 * q2))) / n;
}

const db = (linear: number) => Math.max(DB_FLOOR, 20 * Math.log10(Math.max(linear, 1e-12)));

function meanSquare(samples: Float32Array, start: number, end: number): number {
  let sum = 0;

  for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;

  return end > start ? sum / (end - start) : 0;
}

export function classifyTone(levelDbfs: number, snrDb: number): Status {
  const t = AUDIO_THRESHOLDS;

  if (levelDbfs >= t.passLevelDbfs && snrDb >= t.passSnrDb) return 'pass';

  if (levelDbfs >= t.warnLevelDbfs && snrDb >= t.warnSnrDb) return 'warn';

  return 'fail';
}

/** Pure detector: used for both generated input and real microphone recordings. SNR compares tone power to everything else in the window. */
export function analyzeSweep(samples: Float32Array, sampleRate: number, source: AudioResult['source'], hz: readonly number[] = SWEEP_HZ): AudioResult {
  const ms = (v: number) => Math.round((v / 1000) * sampleRate);
  const p = SWEEP_PLAN;
  const noiseFloorDbfs = db(Math.sqrt(meanSquare(samples, ms(p.noiseStartMs), Math.min(samples.length, ms(p.noiseEndMs)))));

  const tones = hz.map<ToneResult>((freq, k) => {
    const start = ms(p.leadMs + k * p.slotMs + p.windowStartMs);
    const end = ms(p.leadMs + k * p.slotMs + p.windowEndMs);

    if (end > samples.length) return { hz: freq, levelDbfs: DB_FLOOR, noiseDbfs: DB_FLOOR, snrDb: 0, status: 'fail', note: 'Recording ended before this tone window.' };
    const amp = goertzelAmplitude(samples, start, end, sampleRate, freq);
    const noisePower = Math.max(meanSquare(samples, start, end) - (amp * amp) / 2, 0);
    const levelDbfs = db(amp);
    const noiseDbfs = db(Math.sqrt(noisePower));
    const snrDb = Math.max(0, db(amp / Math.SQRT2) - noiseDbfs);

    return { hz: freq, levelDbfs: round(levelDbfs, 1), noiseDbfs: round(noiseDbfs, 1), snrDb: round(snrDb, 1), status: classifyTone(levelDbfs, snrDb) };
  });

  return { source, sampleRate, durationMs: Math.round((samples.length / sampleRate) * 1000), noiseFloorDbfs: round(noiseFloorDbfs, 1), tones, overall: worst(tones.map((t) => t.status)), thresholds: AUDIO_THRESHOLDS };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;

  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

 return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export type GeneratedVariant = 'healthy' | 'dead-2khz' | 'noisy';

export const GENERATED_VARIANTS: Record<GeneratedVariant, { label: string; amplitude: number; noiseRms: number; deadHz: number[] }> = {
  healthy: { label: 'Healthy tones', amplitude: 0.25, noiseRms: 0.002, deadHz: [] },
  'dead-2khz': { label: 'Silent 2 kHz band', amplitude: 0.25, noiseRms: 0.002, deadHz: [2000] },
  noisy: { label: 'Excess noise', amplitude: 0.25, noiseRms: 0.08, deadHz: [] },
};

/** Deterministic stand-in for a microphone recording. It exercises the detector only; it is not audio hardware. */
export function generateSweepInput(variant: GeneratedVariant, sampleRate = 48000, latencyMs = 60): Float32Array {
  const v = GENERATED_VARIANTS[variant];
  const out = new Float32Array(Math.round((sweepDurationMs() / 1000) * sampleRate));
  const rand = mulberry32(2026);
  const fade = Math.round(0.005 * sampleRate);

  for (let i = 0; i < out.length; i++) {
    const u1 = Math.max(rand(), 1e-9), u2 = rand();
    out[i] = v.noiseRms * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  SWEEP_HZ.forEach((hz, k) => {
    if (v.deadHz.includes(hz)) return;
    const start = Math.round(((SWEEP_PLAN.leadMs + k * SWEEP_PLAN.slotMs + latencyMs) / 1000) * sampleRate);
    const len = Math.round((SWEEP_PLAN.toneMs / 1000) * sampleRate);

    for (let i = 0; i < len && start + i < out.length; i++) {
      const env = Math.min(1, i / fade, (len - i) / fade);
      out[start + i]! += v.amplitude * env * Math.sin((2 * Math.PI * hz * i) / sampleRate);
    }
  });

  return out;
}
