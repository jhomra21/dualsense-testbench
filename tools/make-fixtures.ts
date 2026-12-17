/**
 * Generates the four SYNTHETIC capture fixtures in public/fixtures/. They are authored with this project's own provisional
 * report layout (src/protocol/constants.ts), so they test the parser/diagnostics pipeline only. They are not recordings of a controller.
 *
 *   bun run fixtures          write files
 *   bun run fixtures:check    fail if the files on disk differ from a fresh generation
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURE_FORMAT } from '../src/io/capture';
import { BUTTON_IDS, type ButtonId } from '../src/protocol/constants';
import { encodeUsbInput } from '../src/protocol/encode';
import { toHex } from '../src/protocol/output';
import { THRESHOLDS } from '../src/diagnostics/diagnostics';

const STEP_MS = 8;
const REST_END = THRESHOLDS.restWindowMs;
const LEFT = [REST_END, 2250] as const;
const RIGHT = [2250, 3500] as const;
const L2 = [3500, 5000] as const;
const R2 = [5000, 6500] as const;
const BUTTONS_START = 6500;
const HOLD_MS = 120;
const PRESS_DELAY_MS = 400;

function rng(seed: number): () => number {
  let a = seed >>> 0;

  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

 return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Scenario { file: string; name: string; description: string; seed: number; drift: boolean; dropRatio: number; deadButton: ButtonId | null; expected: string }

const SCENARIOS: Scenario[] = [
  { file: 'synthetic-healthy', name: 'Synthetic healthy', description: 'SYNTHETIC. Centered sticks, two full circles, full trigger ramps, every control pressed in order, steady ~125 Hz with no sequence gaps.', seed: 11, drift: false, dropRatio: 0, deadButton: null, expected: 'Every diagnostic passes except the output check, which stays warn until a command is sent.' },
  { file: 'synthetic-stick-drift', name: 'Synthetic stick drift', description: 'SYNTHETIC. Like healthy, but the left stick rests +22 / +10 counts off center.', seed: 12, drift: true, dropRatio: 0, deadButton: null, expected: 'The Stick rest / drift check fails; others behave as healthy.' },
  { file: 'synthetic-dropped-reports', name: 'Synthetic dropped reports', description: 'SYNTHETIC. Like healthy, but about 12% of reports are removed, leaving timing holes and sequence-counter gaps.', seed: 13, drift: false, dropRatio: 0.12, deadButton: null, expected: 'The Report rate & drops check fails; others behave as healthy.' },
  { file: 'synthetic-dead-button', name: 'Synthetic dead button', description: 'SYNTHETIC. Like healthy, but Cross never registers when prompted.', seed: 14, drift: false, dropRatio: 0, deadButton: 'cross', expected: 'The Guided button sequence check fails on Cross; others behave as healthy.' },
];

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

const ramp = (t: number, [from, to]: readonly [number, number]): number => {
  const up = 600, hold = 300, down = 600;
  const u = t - from;

  if (u < 0 || t >= to) return 0;

  if (u < up) return (u / up) * 255;

  if (u < up + hold) return 255;

  return Math.max(0, 255 - ((u - up - hold) / down) * 255);
};

function buildPresses(dead: ButtonId | null): { id: ButtonId; from: number; to: number }[] {
  const presses: { id: ButtonId; from: number; to: number }[] = [];
  let promptStart = BUTTONS_START;

  for (const id of BUTTON_IDS) {
    if (id === dead) { promptStart += THRESHOLDS.buttonTimeoutMs; continue; }

    const from = Math.round((promptStart + PRESS_DELAY_MS) / STEP_MS) * STEP_MS;
    presses.push({ id, from, to: from + HOLD_MS });
    promptStart = from;
  }

  return presses;
}

function generate(s: Scenario) {
  const rand = rng(s.seed);
  const presses = buildPresses(s.deadButton);
  const endMs = presses.at(-1)!.to + 800;
  const count = Math.floor(endMs / STEP_MS);
  const reports: { t: number; hex: string }[] = [];
  const noise = (amp: number) => Math.round((rand() * 2 - 1) * amp);

  for (let i = 0; i < count; i++) {
    const report = generateFrame(s, i, presses, noise, rand);

    if (report) reports.push(report);
  }

  const header = {
    format: CAPTURE_FORMAT, version: 1, name: s.name, description: s.description, synthetic: true, source: 'tools/make-fixtures.ts',
    device: { vendorId: 0x054c, productId: 0x0ce6, productName: 'Synthetic DualSense (fixture, no hardware)' },
    phases: { buttonsStartMs: BUTTONS_START },
    notes: [
      'Generated with the project\'s own provisional report layout; proves parser/diagnostic behavior only, never controller behavior.',
      `Expected outcome: ${s.expected}`,
    ],
  };

  const head = JSON.stringify(header, null, 2).replace(/\n}$/, '');

  return `${head},\n  "reports": [\n${reports.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ]\n}\n`;
}

function generateFrame(s: Scenario, index: number, presses: ReturnType<typeof buildPresses>, noise: (amp: number) => number, random: () => number): { t: number; hex: string } | null {
  const nominal = index * STEP_MS;
  const timestampOffset = Math.floor(random() * 3) - 1;
  const coordinates = stickCoordinates(nominal, s.drift, noise);
  const triggerValues = clamp(ramp(nominal, L2));
  const rightTrigger = clamp(ramp(nominal, R2));
  const pressed = pressedButtons(nominal, presses);
  const l2 = pressed.has('l2') ? 255 : triggerValues;
  const r2 = pressed.has('r2') ? 255 : rightTrigger;

  if (l2 >= 240) pressed.add('l2');

  if (r2 >= 240) pressed.add('r2');

  const payload = encodeUsbInput({
    seq: index, ...coordinates, l2, r2, pressed,
    gyro: { x: noise(3), y: noise(3), z: noise(3) },
    accel: { x: noise(8), y: noise(8), z: 8192 + noise(8) },
    sensorTimestamp: index * 24000,
    touch: pressed.has('touchpad') ? { x: 960, y: 540 } : null,
    statusByte: 0x18,
  });

  if (!shouldKeepReport(index, s.dropRatio, random)) return null;

  return { t: nominal + timestampOffset, hex: toHex(Uint8Array.of(0x01, ...payload)) };
}

function stickCoordinates(nominal: number, drift: boolean, noise: (amp: number) => number): Pick<Parameters<typeof encodeUsbInput>[0], 'lx' | 'ly' | 'rx' | 'ry'> {
  const driftX = drift ? 22 : 0;
  const driftY = drift ? 10 : 0;
  const left = [128 + driftX + noise(1), 128 + driftY + noise(1)];
  const right = [128 + noise(1), 128 + noise(1)];

  if (nominal >= LEFT[0] && nominal < LEFT[1]) left.splice(0, 2, ...circleCoordinates(nominal, LEFT));

  if (nominal >= RIGHT[0] && nominal < RIGHT[1]) right.splice(0, 2, ...circleCoordinates(nominal, RIGHT));

  return { lx: left[0]!, ly: left[1]!, rx: right[0]!, ry: right[1]! };
}

function circleCoordinates(nominal: number, window: readonly [number, number]): [number, number] {
  const elapsed = nominal - window[0];
  const radius = elapsed < 250 ? 0.98 * (elapsed / 250) : 0.98;
  const angle = elapsed < 250 ? 0 : (2 * Math.PI * (elapsed - 250)) / (window[1] - window[0] - 250);

  return [
    clamp(127.5 + 127.5 * radius * Math.cos(angle)),
    clamp(127.5 + 127.5 * radius * Math.sin(angle)),
  ];
}

function pressedButtons(nominal: number, presses: ReturnType<typeof buildPresses>): Set<ButtonId> {
  const pressed = new Set<ButtonId>();

  for (const press of presses) {
    if (nominal >= press.from && nominal < press.to) pressed.add(press.id);
  }

  return pressed;
}

function shouldKeepReport(index: number, dropRatio: number, random: () => number): boolean {
  return index === 0 || dropRatio === 0 || random() >= dropRatio;
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fixtures');
const check = process.argv.includes('--check');

mkdirSync(dir, { recursive: true });

let stale = 0;

for (const s of SCENARIOS) {
  const body = generate(s);
  const path = join(dir, `${s.file}.json`);

  if (check) {
    const disk = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;

    if (disk !== body) { console.error(`STALE ${path}`); stale++; } else console.log(`ok    ${s.file}.json`);
  } else {
    writeFileSync(path, body);
    console.log(`wrote ${path} (${(body.length / 1024).toFixed(0)} KiB)`);
  }
}

if (stale) process.exit(1);
