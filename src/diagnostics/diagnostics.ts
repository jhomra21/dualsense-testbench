import { BUTTON_IDS, BUTTON_LABELS, type ButtonId } from '../protocol/constants';
import type { ParsedReport } from '../protocol/types';
import { mean, percentile, round, stddev, worst, type Status } from './stats';

export type { Status };

/** All pass/fail limits live here. They are engineering guesses for a first-pass bench, not Sony specifications. */
export const THRESHOLDS = {
  restWindowMs: 1000, restMinSamples: 30,
  restOffsetPass: 8, restOffsetWarn: 16, restNoisePass: 6, restNoiseWarn: 12,
  rangeLowPass: 15, rangeHighPass: 240, rangeLowWarn: 40, rangeHighWarn: 215, rangeExercisedSpan: 60,
  shapeBins: 36, shapeMinRadius: 0.5, shapeMinSamples: 20, shapeBinsPass: 32, shapeBinsWarn: 24,
  shapeRoundnessPass: 0.12, shapeRoundnessWarn: 0.2, shapePeakPass: 0.9, shapePeakWarn: 0.75,
  triggerLowMax: 8, triggerHighMin: 245, triggerBackstep: 3, triggerExercisedTravel: 20,
  buttonTimeoutMs: 2000,
  rateMinReports: 50, rateP50MaxMs: 10, rateP99WarnMs: 25, dropFailRatio: 0.02,
  batteryLowPercent: 10,
} as const;

export type CheckId = 'signature' | 'rest' | 'sticks' | 'triggers' | 'buttons' | 'rate' | 'battery' | 'motion' | 'output';
export type Measured = Record<string, number | string | boolean | null>;
export interface Check {
  id: CheckId;
  label: string;
  status: Status;
  summary: string;
  measured: Measured;
  thresholds: Record<string, string>;
  notes: string[];
}

export interface OutputAttempt {
  at: number;
  transport: 'webhid' | 'node-hid';
  hex: string;
  result: 'accepted' | 'rejected';
  error?: string;
}
export interface DiagnosticsInput {
  reports: ParsedReport[];
  rejected: { t: number; reason: string; message: string }[];
  outputs: OutputAttempt[];
  /** Stream time at which the guided button prompts began; null until the user (or a fixture) marks it. */
  buttonsStartMs: number | null;
}
export interface DiagnosticsResult {
  overall: Status;
  checks: Check[];
  reportCount: number;
  durationMs: number;
}

const mk = (id: CheckId, label: string, status: Status, summary: string, measured: Measured, thresholds: Record<string, string>, notes: string[] = []): Check =>
  ({ id, label, status, summary, measured, thresholds, notes });

const SMALL_SAMPLE = 'Not enough data yet.';

export function checkSignature(input: DiagnosticsInput): Check {
  const ok = input.reports.length;
  const bad = input.rejected.length;
  const first = input.rejected[0]?.message;
  const status: Status = bad === 0 ? (ok ? 'pass' : 'warn') : ok === 0 ? 'fail' : 'warn';
  const summary = bad === 0 ? (ok ? 'All reports match the USB input signature (ID 0x01, 64 bytes).' : 'No reports received.') : first ?? 'Rejected reports.';
  return mk('signature', 'Report signature', status, summary, { accepted: ok, rejected: bad }, { rejected: '0' },
    ['Bluetooth reports use a different layout and are not decoded; use a USB cable.']);
}

export function checkRest(reports: ParsedReport[]): Check {
  const th = THRESHOLDS;
  const thresholds = { offset: `|mean-128| ≤ ${th.restOffsetPass} (warn ≤ ${th.restOffsetWarn})`, noise: `peak-to-peak ≤ ${th.restNoisePass} (warn ≤ ${th.restNoiseWarn})`, window: `first ${th.restWindowMs} ms, ≥ ${th.restMinSamples} reports` };
  const t0 = reports[0]?.t ?? 0;
  const rest = reports.filter((r) => r.t - t0 < th.restWindowMs);
  if (rest.length < th.restMinSamples) return mk('rest', 'Stick rest / drift', 'warn', `${SMALL_SAMPLE} ${rest.length} rest samples.`, { samples: rest.length }, thresholds);
  const measured: Measured = { samples: rest.length };
  const statuses: Status[] = [];
  let worstAxis = '';
  let worstOffset = 0;
  for (const axis of ['lx', 'ly', 'rx', 'ry'] as const) {
    const v = rest.map((r) => r[axis]);
    const m = mean(v);
    const offset = m - 128;
    const pp = Math.max(...v) - Math.min(...v);
    measured[`${axis}Mean`] = round(m); measured[`${axis}Std`] = round(stddev(v)); measured[`${axis}PeakToPeak`] = pp;
    statuses.push(Math.abs(offset) <= th.restOffsetPass ? 'pass' : Math.abs(offset) <= th.restOffsetWarn ? 'warn' : 'fail');
    statuses.push(pp <= th.restNoisePass ? 'pass' : pp <= th.restNoiseWarn ? 'warn' : 'fail');
    if (Math.abs(offset) > Math.abs(worstOffset)) { worstOffset = offset; worstAxis = axis; }
  }
  const status = worst(statuses);
  return mk('rest', 'Stick rest / drift', status, status === 'pass' ? `Sticks rest near center (worst offset ${round(worstOffset, 1)} on ${worstAxis}).` : `Rest offset ${round(worstOffset, 1)} counts on ${worstAxis} or noisy rest signal.`, measured, thresholds);
}

interface Shape { samples: number; minX: number; maxX: number; minY: number; maxY: number; bins: number; roundness: number; peak: number }
export function stickShape(points: { x: number; y: number }[]): Shape {
  const th = THRESHOLDS;
  const binMax = Array.from({ length: th.shapeBins }, () => 0);
  let minX = 255, maxX = 0, minY = 255, maxY = 0, used = 0, peak = 0;
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    const dx = (p.x - 127.5) / 127.5, dy = (p.y - 127.5) / 127.5;
    const r = Math.hypot(dx, dy);
    if (r < th.shapeMinRadius) continue;
    used++;
    peak = Math.max(peak, r);
    const bin = Math.min(th.shapeBins - 1, Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * th.shapeBins));
    binMax[bin] = Math.max(binMax[bin]!, r);
  }
  const covered = binMax.filter((v) => v > 0);
  const avg = mean(covered);
  const roundness = covered.length ? (Math.max(...covered) - Math.min(...covered)) / avg : NaN;
  return { samples: used, minX, maxX, minY, maxY, bins: covered.length, roundness, peak };
}

export function checkSticks(reports: ParsedReport[]): Check {
  const th = THRESHOLDS;
  const thresholds = {
    range: `min ≤ ${th.rangeLowPass} and max ≥ ${th.rangeHighPass} per axis (warn ≤ ${th.rangeLowWarn} / ≥ ${th.rangeHighWarn})`,
    coverage: `≥ ${th.shapeBinsPass}/${th.shapeBins} angle bins (warn ≥ ${th.shapeBinsWarn})`,
    circularity: `radius spread ≤ ${th.shapeRoundnessPass} (warn ≤ ${th.shapeRoundnessWarn})`,
    peak: `peak radius ≥ ${th.shapePeakPass} (warn ≥ ${th.shapePeakWarn})`,
  };
  const t0 = reports[0]?.t ?? 0;
  const moving = reports.filter((r) => r.t - t0 >= th.restWindowMs);
  const measured: Measured = {};
  const statuses: Status[] = [];
  const notes: string[] = [];
  for (const [name, kx, ky] of [['left', 'lx', 'ly'], ['right', 'rx', 'ry']] as const) {
    const shape = stickShape(moving.map((r) => ({ x: r[kx], y: r[ky] })));
    const exercised = shape.samples >= th.shapeMinSamples && shape.maxX - shape.minX >= th.rangeExercisedSpan;
    Object.assign(measured, { [`${name}MinX`]: shape.minX, [`${name}MaxX`]: shape.maxX, [`${name}MinY`]: shape.minY, [`${name}MaxY`]: shape.maxY, [`${name}Bins`]: shape.bins, [`${name}Roundness`]: round(shape.roundness, 3), [`${name}PeakRadius`]: round(shape.peak, 3) });
    if (!exercised) { statuses.push('warn'); notes.push(`${name} stick was not rotated through its range (or does not respond).`); continue; }
    const rangeStatus = (lo: number, hi: number): Status => (lo <= th.rangeLowPass && hi >= th.rangeHighPass ? 'pass' : lo <= th.rangeLowWarn && hi >= th.rangeHighWarn ? 'warn' : 'fail');
    statuses.push(rangeStatus(shape.minX, shape.maxX), rangeStatus(shape.minY, shape.maxY));
    statuses.push(shape.bins >= th.shapeBinsPass ? 'pass' : shape.bins >= th.shapeBinsWarn ? 'warn' : 'fail');
    statuses.push(shape.roundness <= th.shapeRoundnessPass ? 'pass' : shape.roundness <= th.shapeRoundnessWarn ? 'warn' : 'fail');
    statuses.push(shape.peak >= th.shapePeakPass ? 'pass' : shape.peak >= th.shapePeakWarn ? 'warn' : 'fail');
  }
  const status = worst(statuses);
  return mk('sticks', 'Stick range & circularity', status, status === 'pass' ? 'Both sticks cover the full range with a round gate.' : notes[0] ?? 'Range, coverage or circularity outside limits.', measured, thresholds, notes);
}

export function checkTriggers(reports: ParsedReport[]): Check {
  const th = THRESHOLDS;
  const thresholds = { endpoints: `rest ≤ ${th.triggerLowMax}, full press ≥ ${th.triggerHighMin}`, monotonic: `no backward step > ${th.triggerBackstep} counts on the first press ramp` };
  const measured: Measured = {};
  const statuses: Status[] = [];
  const notes: string[] = [];
  for (const key of ['l2', 'r2'] as const) {
    const v = reports.map((r) => r[key]);
    if (!v.length) { statuses.push('warn'); continue; }
    const lo = Math.min(...v), hi = Math.max(...v);
    measured[`${key}Min`] = lo; measured[`${key}Max`] = hi; measured[`${key}Travel`] = hi - lo;
    if (hi - lo < th.triggerExercisedTravel) { statuses.push('warn'); notes.push(`${key.toUpperCase()} was not pressed.`); measured[`${key}Backsteps`] = null; continue; }
    const firstHigh = v.findIndex((x) => x >= hi * 0.98);
    let rampStart = firstHigh;
    while (rampStart > 0 && v[rampStart - 1]! > lo + 2) rampStart--;
    let backsteps = 0;
    for (let i = rampStart + 1; i <= firstHigh; i++) if (v[i]! < v[i - 1]! - th.triggerBackstep) backsteps++;
    measured[`${key}Backsteps`] = backsteps;
    statuses.push(lo <= th.triggerLowMax && hi >= th.triggerHighMin ? 'pass' : 'fail');
    statuses.push(backsteps === 0 ? 'pass' : backsteps <= 2 ? 'warn' : 'fail');
  }
  const status = worst(statuses);
  return mk('triggers', 'Trigger travel', status, status === 'pass' ? 'Both triggers reach rest and full-press endpoints with monotonic travel.' : notes[0] ?? 'Trigger endpoint or monotonicity outside limits.', measured, thresholds, notes);
}

export interface ButtonStep { id: ButtonId; label: string; status: 'pass' | 'fail' | 'pending'; promptedAtMs: number; pressedAtMs: number | null }
/** Prompts run in order. Each starts when the previous press was seen (or timed out); a rising edge inside its timeout window passes it. */
export function evaluateButtons(reports: ParsedReport[], startMs: number, timeoutMs = THRESHOLDS.buttonTimeoutMs, order: readonly ButtonId[] = BUTTON_IDS): ButtonStep[] {
  const lastT = reports.at(-1)?.t ?? startMs;
  const steps: ButtonStep[] = [];
  let promptStart = startMs;
  const firstIndex = reports.findIndex((r) => r.t >= startMs);
  let cursor = firstIndex < 0 ? reports.length : firstIndex;
  for (const id of order) {
    const base = { id, label: BUTTON_LABELS[id], promptedAtMs: promptStart };
    if (steps.some((s) => s.status === 'pending')) { steps.push({ ...base, status: 'pending', pressedAtMs: null }); continue; }
    let pressedAt: number | null = null;
    for (let i = cursor; i < reports.length; i++) {
      const r = reports[i]!;
      if (r.t > promptStart + timeoutMs) break;
      const prev = reports[i - 1];
      if (r.buttons[id] && !(prev?.buttons[id])) { pressedAt = r.t; cursor = i + 1; break; }
    }
    if (pressedAt !== null) { steps.push({ ...base, status: 'pass', pressedAtMs: pressedAt }); promptStart = pressedAt; continue; }
    if (lastT > promptStart + timeoutMs) {
      steps.push({ ...base, status: 'fail', pressedAtMs: null });
      promptStart += timeoutMs;
      while (cursor < reports.length && reports[cursor]!.t < promptStart) cursor++;
      continue;
    }
    steps.push({ ...base, status: 'pending', pressedAtMs: null });
  }
  return steps;
}

export function checkButtons(reports: ParsedReport[], buttonsStartMs: number | null): Check {
  const thresholds = { timeout: `${THRESHOLDS.buttonTimeoutMs} ms per prompted control`, detection: 'rising edge of the decoded bit' };
  if (buttonsStartMs === null) return mk('buttons', 'Guided button sequence', 'warn', 'Guided button prompts have not been started.', { started: false }, thresholds);
  const steps = evaluateButtons(reports, buttonsStartMs);
  const failed = steps.filter((s) => s.status === 'fail');
  const pending = steps.filter((s) => s.status === 'pending');
  const passed = steps.length - failed.length - pending.length;
  const status: Status = failed.length ? 'fail' : pending.length ? 'warn' : 'pass';
  const measured: Measured = { passed, failed: failed.length, pending: pending.length, failedControls: failed.map((s) => s.label).join(', ') || null };
  for (const s of steps) measured[`${s.id}`] = s.status === 'pass' ? `${round(s.pressedAtMs! - s.promptedAtMs, 0)} ms` : s.status;
  const summary = failed.length ? `No press seen within the timeout: ${failed.map((s) => s.label).join(', ')}.` : pending.length ? `Waiting for ${pending[0]!.label} (${passed}/${steps.length} done).` : `All ${steps.length} controls pressed in sequence.`;
  return mk('buttons', 'Guided button sequence', status, summary, measured, thresholds);
}

export function checkRate(reports: ParsedReport[]): Check {
  const th = THRESHOLDS;
  const thresholds = {
    interval: `p50 ≤ ${th.rateP50MaxMs} ms (≥ ${1000 / th.rateP50MaxMs} Hz); p99 ≤ ${th.rateP99WarnMs} ms or warn`,
    sequence: `0 sequence gaps to pass; fail above ${th.dropFailRatio * 100}% missing`,
    sample: `≥ ${th.rateMinReports} reports`,
  };
  if (reports.length < th.rateMinReports) return mk('rate', 'Report rate & drops', 'warn', `${SMALL_SAMPLE} ${reports.length} reports.`, { reports: reports.length }, thresholds);
  const intervals: number[] = [];
  let dropped = 0, duplicates = 0, nonMonotonic = 0;
  for (let i = 1; i < reports.length; i++) {
    const dt = reports[i]!.t - reports[i - 1]!.t;
    if (dt < 0) nonMonotonic++; else intervals.push(dt);
    const gap = (reports[i]!.seq - reports[i - 1]!.seq) & 0xff;
    if (gap === 0) duplicates++; else dropped += gap - 1;
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const p50 = percentile(sorted, 0.5), p95 = percentile(sorted, 0.95), p99 = percentile(sorted, 0.99);
  const dropRatio = dropped / (dropped + reports.length - 1);
  const spanMs = reports.at(-1)!.t - reports[0]!.t;
  const status: Status = p50 > th.rateP50MaxMs || dropRatio > th.dropFailRatio ? 'fail' : dropped > 0 || p99 > th.rateP99WarnMs || duplicates > 0 || nonMonotonic > 0 ? 'warn' : 'pass';
  const measured: Measured = { reports: reports.length, meanHz: round(spanMs > 0 ? ((reports.length - 1) / spanMs) * 1000 : 0, 1), p50Ms: round(p50), p95Ms: round(p95), p99Ms: round(p99), maxMs: round(sorted.at(-1) ?? 0), sequenceGaps: dropped, dropRatioPct: round(dropRatio * 100, 2), duplicateSeq: duplicates, nonMonotonicTimestamps: nonMonotonic };
  return mk('rate', 'Report rate & drops', status, `${measured.meanHz} Hz, p50 ${measured.p50Ms} / p95 ${measured.p95Ms} / p99 ${measured.p99Ms} ms, ${dropped} missing by sequence counter.`, measured, thresholds,
    ['Sequence counter is byte 7 of the USB report (provisional); it is assumed to increment by one per report.']);
}

export function checkBattery(reports: ParsedReport[]): Check {
  const thresholds = { state: 'discharging / charging / full', low: `warn at ≤ ${THRESHOLDS.batteryLowPercent}%` };
  const last = reports.at(-1);
  if (!last) return mk('battery', 'Battery readout', 'warn', 'No reports yet.', {}, thresholds);
  const b = last.battery;
  const measured: Measured = { state: b.state, percent: b.percent, levelNibble: b.nibble, chargeCode: b.chargeCode };
  const status: Status = b.state === 'error' ? 'fail' : b.state === 'unknown' || b.percent === null ? 'warn' : b.state === 'discharging' && b.percent <= THRESHOLDS.batteryLowPercent ? 'warn' : 'pass';
  return mk('battery', 'Battery readout', status, b.percent === null ? `Battery state ${b.state} (code 0x${b.chargeCode.toString(16)}).` : `${b.percent}% · ${b.state}`, measured, thresholds,
    ['Decoded from status byte 53 per the Linux driver (nibble×10+5); percent is coarse and unverified.']);
}

export function checkMotion(reports: ParsedReport[]): Check {
  const thresholds = { sensors: 'non-zero accelerometer data present', touch: 'informational' };
  if (!reports.length) return mk('motion', 'Motion, touch & mute', 'warn', 'No reports yet.', {}, thresholds);
  const mags = reports.map((r) => Math.hypot(r.accel.x, r.accel.y, r.accel.z));
  const gyroStd = stddev(reports.map((r) => Math.hypot(r.gyro.x, r.gyro.y, r.gyro.z)));
  const touchReports = reports.filter((r) => r.touch.some((p) => p.active)).length;
  const live = mags.some((m) => m > 0);
  const tsMonotonic = reports.every((r, i) => i === 0 || ((r.sensorTimestamp - reports[i - 1]!.sensorTimestamp) >>> 0) < 0x80000000);
  return mk('motion', 'Motion, touch & mute', live ? 'pass' : 'warn', live ? 'Accelerometer data is non-zero.' : 'Accelerometer reads all zero: sensor stream missing or layout wrong.',
    { accelMeanMagnitude: round(mean(mags), 0), gyroMagnitudeStd: round(gyroStd, 1), reportsWithTouch: touchReports, sensorTimestampMonotonic: tsMonotonic, muteSeen: reports.some((r) => r.buttons.mute) }, thresholds);
}

export function checkOutput(outputs: OutputAttempt[]): Check {
  const thresholds = { accepted: 'sendReport/write resolved without error', effect: 'not measurable by this bench' };
  const last = outputs.at(-1);
  if (!last) return mk('output', 'Output command', 'warn', 'No output command sent.', { attempts: 0 }, thresholds);
  const accepted = outputs.filter((o) => o.result === 'accepted').length;
  const measured: Measured = { attempts: outputs.length, accepted, lastResult: last.result, lastTransport: last.transport };
  if (last.result === 'rejected') return mk('output', 'Output command', 'fail', `Command rejected: ${last.error ?? 'unknown error'}`, measured, thresholds);
  return mk('output', 'Output command', 'pass', 'Command accepted by the transport. Physical effect and report layout are not verified.', measured, thresholds,
    ['Accepted means the write call did not throw. Confirm lightbar/rumble/trigger behavior by eye and hand.']);
}

export function runDiagnostics(input: DiagnosticsInput): DiagnosticsResult {
  const { reports } = input;
  const checks = [
    checkSignature(input), checkRest(reports), checkSticks(reports), checkTriggers(reports), checkButtons(reports, input.buttonsStartMs),
    checkRate(reports), checkBattery(reports), checkMotion(reports), checkOutput(input.outputs),
  ];
  return { overall: worst(checks.map((c) => c.status)), checks, reportCount: reports.length, durationMs: reports.length ? reports.at(-1)!.t - reports[0]!.t : 0 };
}
