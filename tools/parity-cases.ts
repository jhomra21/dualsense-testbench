/** Deterministic inputs for tools/parity.ts. Every scenario is derived from fixed seeds. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateSweepInput, GENERATED_VARIANTS, type AudioResult, type GeneratedVariant } from '../src/audio/analysis';
import type { OutputAttempt } from '../src/diagnostics/diagnostics';
import { capturedFrames, parseCapture } from '../src/io/capture';
import { BUTTON_IDS, type ButtonId } from '../src/protocol/constants';
import { encodeUsbInput } from '../src/protocol/encode';
import type { AudioOutput, OutputOptions, TriggerEffect } from '../src/protocol/output';
import type { RawReport } from '../src/protocol/types';
import { ROOT } from './core-config';

export interface Scenario {
  name: string;
  frames: RawReport[];
  outputs: OutputAttempt[];
  buttonsStartMs: number | null;
  /** Compare per-frame parse results for this many leading frames. */
  parseFrames: number;
}

export interface AudioCase {
  name: string;
  samples: Float32Array;
  sampleRate: number;
  source: AudioResult['source'];
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rebase = (frames: RawReport[]): RawReport[] => frames.map((frame) => ({ ...frame, t: frame.t - frames[0]!.t }));

const ACCEPTED: OutputAttempt = { at: 1, transport: 'webhid', hex: '02', result: 'accepted' };
const REJECTED: OutputAttempt = { at: 2, transport: 'node-hid', hex: '02', result: 'rejected', error: 'Write failed: "boom" \\ é 日本' };
const REJECTED_SILENT: OutputAttempt = { at: 3, transport: 'win32-hid', hex: '02', result: 'rejected' };
const REJECTED_EMPTY: OutputAttempt = { at: 4, transport: 'win32-hid', hex: '02', result: 'rejected', error: '' };

function variantsOf(name: string, frames: RawReport[], start: number | null): Scenario[] {
  const outputVariants: [string, OutputAttempt[]][] = [
    ['none', []], ['accepted', [ACCEPTED]], ['rejected-text', [ACCEPTED, REJECTED]], ['rejected-silent', [REJECTED_SILENT]],
    ['rejected-empty', [REJECTED_EMPTY]], ['recovered', [REJECTED, ACCEPTED]],
  ];

  const scenarios = outputVariants.map(([label, outputs]): Scenario => ({ name: `${name}/${label}`, frames, outputs, buttonsStartMs: start, parseFrames: label === 'none' ? frames.length : 0 }));
  scenarios.push({ name: `${name}/no-buttons-start`, frames, outputs: [], buttonsStartMs: null, parseFrames: 0 });

  for (const cut of [0, 1, 40, 300, 700]) scenarios.push({ name: `${name}/first-${cut}`, frames: frames.slice(0, cut), outputs: [], buttonsStartMs: start, parseFrames: 0 });

  return scenarios;
}

export function fixtureScenarios(): Scenario[] {
  const dir = join(ROOT, 'public', 'fixtures');

  return readdirSync(dir).filter((file) => file.endsWith('.json')).sort().flatMap((file) => {
    const capture = parseCapture(readFileSync(join(dir, file), 'utf8'));

    return variantsOf(file.replace('.json', ''), rebase(capturedFrames(capture)), capture.phases.buttonsStartMs);
  });
}

interface Behavior {
  frames: number;
  stepMs: number;
  restOffset: number;
  restNoise: number;
  leftRadius: number;
  rightRadius: number;
  coverage: number;
  triggerHigh: number;
  triggerBackstep: number;
  seqGapEvery: number;
  duplicateEvery: number;
  skip: readonly number[];
  status: number;
  accel: number;
  backwardsEvery: number;
  badEvery: number;
}

const BASE: Behavior = {
  frames: 1700, stepMs: 8, restOffset: 0, restNoise: 2, leftRadius: 1, rightRadius: 1, coverage: 1, triggerHigh: 255, triggerBackstep: 0,
  seqGapEvery: 0, duplicateEvery: 0, skip: [], status: 0x15, accel: 4096, backwardsEvery: 0, badEvery: 0,
};

const BEHAVIORS: [string, Partial<Behavior>][] = [
  ['perfect', {}], ['drift-warn', { restOffset: 12 }], ['drift-fail', { restOffset: 22 }], ['noise-warn', { restNoise: 8 }], ['noise-fail', { restNoise: 16 }],
  ['peak-warn', { leftRadius: 0.8 }], ['peak-fail', { rightRadius: 0.6 }], ['bins-warn', { coverage: 0.78 }], ['bins-fail', { coverage: 0.5 }],
  ['unexercised', { coverage: 0.05 }], ['trigger-endpoint', { triggerHigh: 230 }], ['trigger-small', { triggerHigh: 24 }], ['trigger-backstep-1', { triggerBackstep: 1 }],
  ['trigger-backstep-4', { triggerBackstep: 4 }], ['seq-gaps-warn', { seqGapEvery: 400 }], ['seq-gaps-fail', { seqGapEvery: 5 }], ['seq-duplicates', { duplicateEvery: 90 }],
  ['time-backwards', { backwardsEvery: 300 }], ['slow-rate', { stepMs: 14 }], ['fast-rate', { stepMs: 4 }], ['skip-buttons', { skip: [5, 6, 18] }],
  ['skip-first', { skip: [0] }], ['skip-many', { skip: [1, 2, 3, 4, 7, 8, 9, 10, 11, 12] }], ['no-accel', { accel: 0 }], ['bad-frames', { badEvery: 37 }],
  ['battery-low', { status: 0x01 }], ['battery-discharging-low', { status: 0x00 }], ['battery-full', { status: 0x2a }], ['battery-error', { status: 0xa3 }],
  ['battery-unknown', { status: 0x77 }], ['battery-clip', { status: 0x1f }],
];

const BAD_FRAMES: RawReport[] = [
  { t: 0, reportId: 0x31, data: new Uint8Array(77) }, { t: 0, reportId: 0x01, data: new Uint8Array(9) }, { t: 0, reportId: 0x05, data: new Uint8Array(63) },
  { t: 0, reportId: 0x01, data: new Uint8Array(62) }, { t: 0, reportId: 0x01, data: new Uint8Array(64) }, { t: 0, reportId: 0x00, data: new Uint8Array(0) },
];

const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

function pressedAt(behavior: Behavior, ms: number, orbitEnd: number): ReadonlySet<ButtonId> {
  const index = Math.floor((ms - orbitEnd) / 500);
  const within = (ms - orbitEnd) % 500 < 200;

  if (ms < orbitEnd || index < 0 || index >= BUTTON_IDS.length || !within || behavior.skip.includes(index)) return new Set();

  return new Set<ButtonId>([BUTTON_IDS[index]!]);
}

function triggerAt(behavior: Behavior, ms: number, orbitEnd: number, rng: () => number): number {
  const start = orbitEnd - 1500;

  if (ms < start || ms > start + 900) return ms > start + 900 && ms < orbitEnd ? 0 : Math.round(rng() * 2);
  const ramp = Math.min(1, (ms - start) / 600) * behavior.triggerHigh;
  const dip = behavior.triggerBackstep > 0 && Math.floor((ms - start) / 40) % 5 === 3 && ms - start < 500 ? behavior.triggerBackstep * 6 : 0;

  return clampByte(ramp - dip);
}

function stickAt(behavior: Behavior, ms: number, side: number, rng: () => number): [number, number] {
  if (ms < 1000) return [128 + behavior.restOffset + (rng() - 0.5) * behavior.restNoise, 128 - behavior.restOffset / 2 + (rng() - 0.5) * behavior.restNoise];
  const radius = side === 0 ? behavior.leftRadius : behavior.rightRadius;
  const angle = ((ms - 1000) / 3000) * Math.PI * 2 * behavior.coverage + side;
  const clipped = (value: number) => clampByte(127.5 + Math.max(-1, Math.min(1, value)) * 127.5);

  return [clipped(Math.cos(angle) * radius), clipped(Math.sin(angle) * radius)];
}

const hits = (period: number, index: number): boolean => period > 0 && index % period === 0;

const touchAt = (index: number): { x: number; y: number } | null => (index % 90 < 30 ? { x: (index * 37) % 1920, y: (index * 11) % 1080 } : null);

interface BehaviorFrames { frames: RawReport[]; start: number }

function behaviorFrames(behavior: Behavior, seed: number): BehaviorFrames {
  const rng = mulberry32(seed);
  const orbitEnd = 4200;
  const frames: RawReport[] = [];
  let seq = 0;
  let clock = 0;

  for (let i = 0; i < behavior.frames; i++) {
    clock += behavior.stepMs + (rng() < 0.1 ? 1 : 0);
    const shifted = i > 0 && hits(behavior.backwardsEvery, i) ? clock - 20 : clock;
    const [lx, ly] = stickAt(behavior, clock, 0, rng);
    const [rx, ry] = stickAt(behavior, clock, 1, rng);
    const l2 = triggerAt(behavior, clock, orbitEnd, rng);
    const jump = hits(behavior.seqGapEvery, i + 1) ? 2 : 1;
    const sequence = hits(behavior.duplicateEvery, i) ? seq : (seq += jump);

    const data = encodeUsbInput({
      seq: sequence, lx, ly, rx, ry, l2, r2: l2, pressed: pressedAt(behavior, clock, orbitEnd), gyro: { x: i % 50, y: -(i % 70), z: 3 }, accel: { x: behavior.accel, y: 0, z: -behavior.accel },
      sensorTimestamp: (0xfffff000 + i * 1000) >>> 0, touch: touchAt(i), statusByte: behavior.status,
    });

    frames.push({ t: shifted, reportId: 1, data });

    if (hits(behavior.badEvery, i)) frames.push({ ...BAD_FRAMES[(i / behavior.badEvery) % BAD_FRAMES.length]!, t: shifted });
  }

  return { frames, start: orbitEnd };
}

export function syntheticScenarios(): Scenario[] {
  return BEHAVIORS.flatMap(([name, overrides], index) => {
    const { frames, start } = behaviorFrames({ ...BASE, ...overrides }, 1000 + index);
    const scenarios = variantsOf(`synthetic-${name}`, rebase(frames), start);

    return scenarios.filter((scenario) => /\/(none|first-300|rejected-text|no-buttons-start)$/.test(scenario.name)).map((scenario) => ({ ...scenario, parseFrames: scenario.name.endsWith('/none') ? 160 : 0 }));
  });
}

/** Unconstrained random bytes: hits every hat value, touch bit pattern and battery nibble. */
export function randomScenarios(): Scenario[] {
  const rng = mulberry32(77);

  const frames = Array.from({ length: 4000 }, (_, i): RawReport => {
    const data = Uint8Array.from({ length: 63 }, () => Math.floor(rng() * 256));

    return { t: i * 8 + Math.floor(rng() * 6), reportId: 1, data };
  });

  return [{ name: 'random-bytes/none', frames, outputs: [], buttonsStartMs: 100, parseFrames: frames.length }];
}

const TRIGGER_SAMPLES: (TriggerEffect | null)[] = [
  null, { mode: 'off' }, { mode: 'continuous', start: 30, force: 200 }, { mode: 'section', start: 10, end: 90, force: 255.5 },
  { mode: 'vibration', frequency: 40, amplitude: -3, start: 300 }, { mode: 'continuous', start: Number.NaN, force: Number.POSITIVE_INFINITY },
];

const AUDIO_SAMPLES: (AudioOutput | null)[] = [
  null, { route: 'speaker', speakerVolume: 0x64, preampGain: 2, micVolume: null }, { route: 'headphones', speakerVolume: 0x3d, preampGain: 0, micVolume: 0x40 },
  { route: 'speaker', speakerVolume: 300, preampGain: 9.7, micVolume: 200 }, { route: 'speaker', speakerVolume: -4, preampGain: -1, micVolume: -0.5 },
  { route: 'headphones', speakerVolume: Number.NaN, preampGain: Number.POSITIVE_INFINITY, micVolume: Number.NaN },
];

export function outputCases(): OutputOptions[] {
  const rng = mulberry32(5);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
  const edge = [0, 0.5, 1.5, 2.5, 127.49999999999999, 254.5, 255, 256, -1, -0.5, 1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 12.7];

  return Array.from({ length: 400 }, (_, i): OutputOptions => ({
    rumbleLeft: i < edge.length ? edge[i]! : rng() * 300 - 20,
    rumbleRight: i < edge.length ? edge[edge.length - 1 - i]! : rng() * 300 - 20,
    lightbar: i % 3 === 0 ? null : { r: pick(edge), g: rng() * 270, b: pick(edge) },
    playerLeds: pick([null, 0, 4, 31, 32, 33, -1, 3.9, 1e10, Number.NaN]),
    micLed: pick([null, 'off', 'on', 'pulse'] as const),
    leftTrigger: pick(TRIGGER_SAMPLES),
    rightTrigger: pick(TRIGGER_SAMPLES),
    audio: pick(AUDIO_SAMPLES),
  }));
}

export function audioCases(): AudioCase[] {
  const cases: AudioCase[] = [];

  for (const rate of [48000, 44100, 16000, 96000]) {
    // SAFETY: Object.keys of the GENERATED_VARIANTS record yields exactly its GeneratedVariant keys.
    for (const variant of Object.keys(GENERATED_VARIANTS) as GeneratedVariant[]) {
      cases.push({ name: `${variant}@${rate}`, samples: generateSweepInput(variant, rate), sampleRate: rate, source: 'generated' });
    }
  }

  const healthy = generateSweepInput('healthy', 48000);
  cases.push({ name: 'truncated-3s', samples: healthy.slice(0, 144000), sampleRate: 48000, source: 'device' });
  cases.push({ name: 'truncated-0.2s', samples: healthy.slice(0, 9600), sampleRate: 48000, source: 'device' });
  cases.push({ name: 'silence', samples: new Float32Array(48000 * 6), sampleRate: 48000, source: 'device' });
  const rng = mulberry32(9);
  cases.push({ name: 'white-noise', samples: Float32Array.from({ length: 48000 * 6 }, () => (rng() - 0.5) * 0.2), sampleRate: 48000, source: 'device' });
  cases.push({ name: 'quiet-tones', samples: healthy.map((value) => value * 0.004), sampleRate: 48000, source: 'device' });

  return cases;
}
