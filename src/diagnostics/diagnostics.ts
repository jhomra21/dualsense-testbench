import { BUTTON_IDS, BUTTON_LABELS, type ButtonId } from '../protocol/constants';
import type { ParsedReport } from '../protocol/types';
import { mean, percentile, round, stddev, worst, type Status } from './stats';

export type { Status };

/** All pass/fail limits live here. They are engineering guesses for a first-pass bench, not Sony specifications. */
export const THRESHOLDS = {
  restWindowMs: 1000, restMinSamples: 30,
  restOffsetPass: 8, restOffsetWarn: 16, restNoisePass: 6, restNoiseWarn: 12,
  rangeLowPass: 15, rangeHighPass: 240, rangeLowWarn: 40, rangeHighWarn: 215, rangeExercisedSpan: 60,
  coverageBins: 36, coverageMinRadius: 0.5, coverageMinSamples: 20, coverageBinsPass: 32, coverageBinsWarn: 24,
  gateRoundnessPass: 0.12, gateRoundnessWarn: 0.2, gatePeakPass: 0.9, gatePeakWarn: 0.75,
  triggerLowMax: 8, triggerHighMin: 245, triggerBackstep: 3, triggerExercisedTravel: 20,
  buttonTimeoutMs: 2000,
  rateMinReports: 50, rateP50MaxMs: 10, rateP99WarnMs: 25, dropFailRatio: 0.02,
  batteryLowPercent: 10,
} as const;

export type CheckId = 'signature' | 'rest' | 'sticks' | 'triggers' | 'buttons' | 'rate' | 'battery' | 'motion' | 'output';

export type Measured = Record<string, number | string | boolean | null>;

const measurementTable = (fields: Measured = {}): Measured => fields;

interface RestAxisMetrics { offset: number; statuses: Status[] }

interface StickEvaluation { statuses: Status[]; note: string | null }

interface TriggerAnalysis { statuses: Status[]; measured: Measured; note: string | null }

interface PromptPress { pressedAt: number | null; cursor: number }

interface PromptResolution { step: ButtonStep; cursor: number; promptStart: number }

interface RateStatistics {
  dropped: number;
  duplicates: number;
  nonMonotonic: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  spanMs: number;
  meanHz: number;
  dropRatio: number;
}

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
  transport: 'webhid' | 'node-hid' | 'win32-hid';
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
  const measured = measurementTable({ samples: rest.length });
  const statuses: Status[] = [];
  let worstAxis = '';
  let worstOffset = 0;

  for (const axis of ['lx', 'ly', 'rx', 'ry'] as const) {
    const result = measureRestAxis(rest, axis, measured);
    statuses.push(...result.statuses);

    if (Math.abs(result.offset) > Math.abs(worstOffset)) { worstOffset = result.offset; worstAxis = axis; }
  }

  const status = worst(statuses);

  return mk('rest', 'Stick rest / drift', status, status === 'pass' ? `Sticks rest near center (worst offset ${round(worstOffset, 1)} on ${worstAxis}).` : `Rest offset ${round(worstOffset, 1)} counts on ${worstAxis} or noisy rest signal.`, measured, thresholds);
}

function measureRestAxis(reports: ParsedReport[], axis: 'lx' | 'ly' | 'rx' | 'ry', measured: Measured): RestAxisMetrics {
  const values = reports.map((report) => report[axis]);
  const average = mean(values);
  const offset = average - 128;
  const peakToPeak = Math.max(...values) - Math.min(...values);
  measured[`${axis}Mean`] = round(average);
  measured[`${axis}Std`] = round(stddev(values));
  measured[`${axis}PeakToPeak`] = peakToPeak;

  return {
    offset,
    statuses: [
      Math.abs(offset) <= THRESHOLDS.restOffsetPass ? 'pass' : Math.abs(offset) <= THRESHOLDS.restOffsetWarn ? 'warn' : 'fail',
      peakToPeak <= THRESHOLDS.restNoisePass ? 'pass' : peakToPeak <= THRESHOLDS.restNoiseWarn ? 'warn' : 'fail',
    ],
  };
}

interface StickGeometry { samples: number; minX: number; maxX: number; minY: number; maxY: number; bins: number; roundness: number; peak: number }

export function measureStickGeometry(points: { x: number; y: number }[]): StickGeometry {
  const th = THRESHOLDS;
  const binMax = Array.from({ length: th.coverageBins }, () => 0);
  let minX = 255, maxX = 0, minY = 255, maxY = 0, used = 0, peak = 0;

  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    const dx = (p.x - 127.5) / 127.5, dy = (p.y - 127.5) / 127.5;
    const r = Math.hypot(dx, dy);

    if (r < th.coverageMinRadius) continue;
    used++;
    peak = Math.max(peak, r);
    const bin = Math.min(th.coverageBins - 1, Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * th.coverageBins));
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
    coverage: `≥ ${th.coverageBinsPass}/${th.coverageBins} angle bins (warn ≥ ${th.coverageBinsWarn})`,
    circularity: `radius spread ≤ ${th.gateRoundnessPass} (warn ≤ ${th.gateRoundnessWarn})`,
    peak: `peak radius ≥ ${th.gatePeakPass} (warn ≥ ${th.gatePeakWarn})`,
  };

  const t0 = reports[0]?.t ?? 0;
  const moving = reports.filter((r) => r.t - t0 >= th.restWindowMs);
  const measured = measurementTable();
  const statuses: Status[] = [];
  const notes: string[] = [];

  for (const [name, kx, ky] of [['left', 'lx', 'ly'], ['right', 'rx', 'ry']] as const) {
    const geometry = measureStickGeometry(moving.map((r) => ({ x: r[kx], y: r[ky] })));
    const result = evaluateStick(name, geometry, measured);
    statuses.push(...result.statuses);

    if (result.note) notes.push(result.note);
  }

  const status = worst(statuses);

  return mk('sticks', 'Stick range & circularity', status, status === 'pass' ? 'Both sticks cover the full range with a round gate.' : notes[0] ?? 'Range, coverage or circularity outside limits.', measured, thresholds, notes);
}

function evaluateStick(name: string, geometry: StickGeometry, measured: Measured): StickEvaluation {
  const th = THRESHOLDS;

  for (const [metric, value] of Object.entries({
    MinX: geometry.minX, MaxX: geometry.maxX, MinY: geometry.minY, MaxY: geometry.maxY,
    Bins: geometry.bins, Roundness: round(geometry.roundness, 3), PeakRadius: round(geometry.peak, 3),
  })) measured[`${name}${metric}`] = value;

  if (geometry.samples < th.coverageMinSamples || geometry.maxX - geometry.minX < th.rangeExercisedSpan) {
    return { statuses: ['warn'], note: `${name} stick was not rotated through its range (or does not respond).` };
  }

  const rangeStatus = (low: number, high: number): Status =>
    low <= th.rangeLowPass && high >= th.rangeHighPass ? 'pass' : low <= th.rangeLowWarn && high >= th.rangeHighWarn ? 'warn' : 'fail';

  return {
    statuses: [
      rangeStatus(geometry.minX, geometry.maxX),
      rangeStatus(geometry.minY, geometry.maxY),
      geometry.bins >= th.coverageBinsPass ? 'pass' : geometry.bins >= th.coverageBinsWarn ? 'warn' : 'fail',
      geometry.roundness <= th.gateRoundnessPass ? 'pass' : geometry.roundness <= th.gateRoundnessWarn ? 'warn' : 'fail',
      geometry.peak >= th.gatePeakPass ? 'pass' : geometry.peak >= th.gatePeakWarn ? 'warn' : 'fail',
    ],
    note: null,
  };
}

export function checkTriggers(reports: ParsedReport[]): Check {
  const th = THRESHOLDS;
  const thresholds = { endpoints: `rest ≤ ${th.triggerLowMax}, full press ≥ ${th.triggerHighMin}`, monotonic: `no backward step > ${th.triggerBackstep} counts on the first press ramp` };
  const measured = measurementTable();
  const statuses: Status[] = [];
  const notes: string[] = [];

  for (const key of ['l2', 'r2'] as const) {
    const result = analyzeTrigger(reports, key);
    statuses.push(...result.statuses);
    Object.assign(measured, result.measured);

    if (result.note) notes.push(result.note);
  }

  const status = worst(statuses);

  return mk('triggers', 'Trigger travel', status, status === 'pass' ? 'Both triggers reach rest and full-press endpoints with monotonic travel.' : notes[0] ?? 'Trigger endpoint or monotonicity outside limits.', measured, thresholds, notes);
}

function analyzeTrigger(reports: ParsedReport[], key: 'l2' | 'r2'): TriggerAnalysis {
  const values = reports.map((report) => report[key]);

  if (!values.length) return { statuses: ['warn'], measured: {}, note: null };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const measured = measurementTable({ [`${key}Min`]: low, [`${key}Max`]: high, [`${key}Travel`]: high - low });

  if (high - low < THRESHOLDS.triggerExercisedTravel) {
    measured[`${key}Backsteps`] = null;

    return { statuses: ['warn'], measured, note: `${key.toUpperCase()} was not pressed.` };
  }

  const firstHigh = values.findIndex((value) => value >= high * 0.98);
  let rampStart = firstHigh;

  while (rampStart > 0 && values[rampStart - 1]! > low + 2) rampStart--;
  const backsteps = countBacksteps(values, rampStart, firstHigh);
  measured[`${key}Backsteps`] = backsteps;

  return {
    statuses: [
      low <= THRESHOLDS.triggerLowMax && high >= THRESHOLDS.triggerHighMin ? 'pass' : 'fail',
      backsteps === 0 ? 'pass' : backsteps <= 2 ? 'warn' : 'fail',
    ],
    measured,
    note: null,
  };
}

function countBacksteps(values: number[], start: number, end: number): number {
  let count = 0;

  for (let i = start + 1; i <= end; i++) {
    if (values[i]! < values[i - 1]! - THRESHOLDS.triggerBackstep) count++;
  }

  return count;
}

export interface ButtonStep { id: ButtonId; label: string; status: 'pass' | 'fail' | 'pending'; promptedAtMs: number; pressedAtMs: number | null }

/** Prompts run in order. Each starts when the previous press was seen (or timed out); a rising edge inside its timeout window passes it. */
export function evaluateButtons(reports: ParsedReport[], startMs: number, timeoutMs = THRESHOLDS.buttonTimeoutMs, order: readonly ButtonId[] = BUTTON_IDS): ButtonStep[] {
  const lastT = reports.at(-1)?.t ?? startMs;
  const steps: ButtonStep[] = [];
  let promptStart = startMs;
  const firstIndex = reports.findIndex((r) => r.t >= startMs);
  let cursor = firstIndex < 0 ? reports.length : firstIndex;
  let pending = false;

  for (const id of order) {
    const resolution = resolvePrompt(reports, id, promptStart, cursor, lastT, timeoutMs, pending);
    steps.push(resolution.step);
    promptStart = resolution.promptStart;
    cursor = resolution.cursor;
    pending = resolution.step.status === 'pending';
  }

  return steps;
}

function resolvePrompt(reports: ParsedReport[], id: ButtonId, promptStart: number, cursor: number, lastT: number, timeoutMs: number, priorPending: boolean): PromptResolution {
  const base = { id, label: BUTTON_LABELS[id], promptedAtMs: promptStart };

  if (priorPending) return { step: { ...base, status: 'pending', pressedAtMs: null }, cursor, promptStart };

  const press = findPromptPress(reports, id, cursor, promptStart + timeoutMs);

  if (press.pressedAt !== null) {
    return {
      step: { ...base, status: 'pass', pressedAtMs: press.pressedAt },
      cursor: press.cursor,
      promptStart: press.pressedAt,
    };
  }

  if (lastT > promptStart + timeoutMs) {
    const nextPrompt = promptStart + timeoutMs;

    return {
      step: { ...base, status: 'fail', pressedAtMs: null },
      cursor: advanceCursor(reports, press.cursor, nextPrompt),
      promptStart: nextPrompt,
    };
  }

  return { step: { ...base, status: 'pending', pressedAtMs: null }, cursor: press.cursor, promptStart };
}

function advanceCursor(reports: ParsedReport[], cursor: number, promptStart: number): number {
  while (cursor < reports.length && reports[cursor]!.t < promptStart) cursor++;

  return cursor;
}

function findPromptPress(reports: ParsedReport[], id: ButtonId, start: number, deadline: number): PromptPress {
  for (let index = start; index < reports.length; index++) {
    const report = reports[index]!;

    if (report.t > deadline) break;

    if (report.buttons[id] && !reports[index - 1]?.buttons[id]) return { pressedAt: report.t, cursor: index + 1 };
  }

  return { pressedAt: null, cursor: start };
}

export function checkButtons(reports: ParsedReport[], buttonsStartMs: number | null): Check {
  const thresholds = { timeout: `${THRESHOLDS.buttonTimeoutMs} ms per prompted control`, detection: 'rising edge of the decoded bit' };

  if (buttonsStartMs === null) return mk('buttons', 'Guided button sequence', 'warn', 'Guided button prompts have not been started.', { started: false }, thresholds);
  const steps = evaluateButtons(reports, buttonsStartMs);
  const failed = steps.filter((s) => s.status === 'fail');
  const pending = steps.filter((s) => s.status === 'pending');
  const passed = steps.length - failed.length - pending.length;
  const status: Status = failed.length ? 'fail' : pending.length ? 'warn' : 'pass';
  const measured = measurementTable({ passed, failed: failed.length, pending: pending.length, failedControls: failed.map((s) => s.label).join(', ') || null });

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
  const stats = measureReportRate(reports);
  const status: Status = stats.p50 > th.rateP50MaxMs || stats.dropRatio > th.dropFailRatio ? 'fail' : stats.dropped > 0 || stats.p99 > th.rateP99WarnMs || stats.duplicates > 0 || stats.nonMonotonic > 0 ? 'warn' : 'pass';

  const measured = measurementTable({
    reports: reports.length, meanHz: round(stats.meanHz, 1), p50Ms: round(stats.p50), p95Ms: round(stats.p95),
    p99Ms: round(stats.p99), maxMs: round(stats.max), sequenceGaps: stats.dropped,
    dropRatioPct: round(stats.dropRatio * 100, 2), duplicateSeq: stats.duplicates,
    nonMonotonicTimestamps: stats.nonMonotonic,
  });

  return mk('rate', 'Report rate & drops', status, `${measured.meanHz} Hz, p50 ${measured.p50Ms} / p95 ${measured.p95Ms} / p99 ${measured.p99Ms} ms, ${stats.dropped} missing by sequence counter.`, measured, thresholds,
    ['Sequence counter is byte 7 of the USB report (provisional); it is assumed to increment by one per report.']);
}

function measureReportRate(reports: ParsedReport[]): RateStatistics {
  const intervals: number[] = [];
  let dropped = 0;
  let duplicates = 0;
  let nonMonotonic = 0;

  for (let index = 1; index < reports.length; index++) {
    const current = reports[index]!;
    const previous = reports[index - 1]!;

    if (current.t < previous.t) nonMonotonic++;
    else intervals.push(current.t - previous.t);
    const gap = (current.seq - previous.seq) & 0xff;

    if (gap === 0) duplicates++;
    else dropped += gap - 1;
  }

  const sorted = intervals.sort((left, right) => left - right);
  const first = reports[0]!;
  const final = reports.at(-1)!;
  const spanMs = final.t - first.t;

  return {
    dropped,
    duplicates,
    nonMonotonic,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted.at(-1) ?? 0,
    spanMs,
    meanHz: spanMs > 0 ? ((reports.length - 1) / spanMs) * 1000 : 0,
    dropRatio: dropped / (dropped + reports.length - 1),
  };
}

export function checkBattery(reports: ParsedReport[]): Check {
  const thresholds = { state: 'discharging / charging / full', low: `warn at ≤ ${THRESHOLDS.batteryLowPercent}%` };
  const last = reports.at(-1);

  if (!last) return mk('battery', 'Battery readout', 'warn', 'No reports yet.', {}, thresholds);
  const b = last.battery;
  const measured = measurementTable({ state: b.state, percent: b.percent, levelNibble: b.nibble, chargeCode: b.chargeCode });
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
  const measured = measurementTable({ attempts: outputs.length, accepted, lastResult: last.result, lastTransport: last.transport });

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
