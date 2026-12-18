/**
 * Exact-parity check: the TypeScript reference, the standalone wasm core and the native
 * dualsense-cli (all C++ core) must produce identical results for the same inputs.
 *   bun run parity [--skip-native]
 * Evidence is written to artifacts/parity.json. Exits non-zero on any mismatch.
 * This proves the three implementations agree with each other. It does not prove the byte
 * offsets match a real controller; those come from community docs and are unverified on hardware.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeSweep } from '../src/audio/analysis';
import { runDiagnostics } from '../src/diagnostics/diagnostics';
import { CoreModule, outputOptionValues } from '../src/protocol/coreRuntime';
import { buildOutputReport, toHex } from '../src/protocol/output';
import { parseInputReport } from '../src/protocol/parse';
import type { ParsedReport, RawReport } from '../src/protocol/types';
import { MANIFEST_FILE, NATIVE_BUILD_DIR, ROOT, WASM_FILE } from './core-config';
import { audioCases, fixtureScenarios, mulberry32, outputCases, randomScenarios, syntheticScenarios, type Scenario } from './parity-cases';

const ARTIFACT_DIR = join(ROOT, 'artifacts');
const skipNative = process.argv.includes('--skip-native');
const mismatches: string[] = [];
const counts: Record<string, number> = {};

const normalize = (text: string): string => JSON.stringify(JSON.parse(text));

function tally(group: string): void {
  counts[group] = (counts[group] ?? 0) + 1;
}

function expectEqual(group: string, label: string, expected: string, actual: string): void {
  tally(group);

  if (expected === actual) return;
  mismatches.push(`${group} ${label}\n  expected ${expected.slice(0, 300)}\n  actual   ${actual.slice(0, 300)}`);
}

function frameHex(frame: RawReport): string {
  return toHex(Uint8Array.of(frame.reportId, ...frame.data));
}

class Native {
  private readonly lines: string[] = [];
  private readonly expectedReplies: string[] = [];

  push(line: string, replies: string): void {
    this.lines.push(line);

    if (replies) this.expectedReplies.push(replies);
  }

  async run(exe: string): Promise<string[]> {
    const child = Bun.spawn([exe, 'parity'], { stdin: new Blob([`${this.lines.join('\n')}\n`]), stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(child.stdout).text();
    const code = await child.exited;

    if (code !== 0) throw new Error(`dualsense-cli parity exited ${code}: ${await new Response(child.stderr).text()}`);
    const replies = output.split(/\r?\n/);
    replies.pop();

    if (replies.length !== this.expectedReplies.length) throw new Error(`native parity produced ${replies.length} replies for ${this.expectedReplies.length} requests; first: ${replies[0]}`);

    return replies;
  }

  labels(): string[] {
    return this.expectedReplies;
  }
}

const num = (value: number): string => (Number.isNaN(value) ? 'NaN' : String(value));
const TRANSPORT = { webhid: 0, 'node-hid': 1, 'win32-hid': 2 } as const;

function scenarioCommands(native: Native, scenario: Scenario): void {
  native.push('reset', '');

  for (const frame of scenario.frames) native.push(`push ${num(frame.t)} ${frameHex(frame)}`, '');
  native.push(`buttons ${scenario.buttonsStartMs === null ? 'none' : num(scenario.buttonsStartMs)}`, '');

  for (const attempt of scenario.outputs) {
    native.push(`output ${attempt.result} ${TRANSPORT[attempt.transport]}${attempt.error === undefined ? '' : ` E${attempt.error}`}`, '');
  }

  native.push('diagnostics', `diagnostics ${scenario.name}`);
}

function referenceDiagnostics(scenario: Scenario): string {
  const reports: ParsedReport[] = [];
  const rejected: { t: number; reason: string; message: string }[] = [];

  for (const frame of scenario.frames) {
    const result = parseInputReport(frame);

    if (result.ok) reports.push(result.report);
    else rejected.push({ t: frame.t, reason: result.reason, message: result.message });
  }

  return JSON.stringify(runDiagnostics({ reports, rejected, outputs: scenario.outputs, buttonsStartMs: scenario.buttonsStartMs }));
}

function checkParse(core: CoreModule, native: Native, scenarios: Scenario[]): string[] {
  const expected: string[] = [];

  for (const scenario of scenarios) {
    for (const frame of scenario.frames.slice(0, scenario.parseFrames)) {
      const reference = JSON.stringify(parseInputReport(frame));
      expectEqual('parse.wasm', scenario.name, reference, JSON.stringify(core.parse(frame)));
      native.push(`parse ${num(frame.t)} ${frameHex(frame)}`, `parse ${scenario.name}`);
      expected.push(reference);
    }
  }

  return expected;
}

function checkDiagnostics(core: CoreModule, native: Native, scenarios: Scenario[]): string[] {
  const expected: string[] = [];

  for (const scenario of scenarios) {
    const reference = referenceDiagnostics(scenario);
    const result = core.diagnostics(scenario.frames, scenario.outputs, scenario.buttonsStartMs);

    expectEqual('diagnostics.wasm', scenario.name, reference, JSON.stringify(result));
    scenarioCommands(native, scenario);
    expected.push(reference);
  }

  return expected;
}

function checkOutput(core: CoreModule, native: Native): string[] {
  const expected: string[] = [];

  for (const [index, options] of outputCases().entries()) {
    const reference = toHex(buildOutputReport(options));
    expectEqual('output.wasm', `#${index}`, reference, toHex(core.buildOutput(options)));
    native.push(`build-output ${outputOptionValues(options).map(num).join(' ')}`, `output #${index}`);
    expected.push(reference);
  }

  return expected;
}

function checkAudio(core: CoreModule, native: Native): string[] {
  mkdirSync(join(ARTIFACT_DIR, 'parity-audio'), { recursive: true });
  const expected: string[] = [];

  for (const [index, item] of audioCases().entries()) {
    const reference = JSON.stringify(analyzeSweep(item.samples, item.sampleRate, item.source));
    const file = join(ARTIFACT_DIR, 'parity-audio', `${index}.f32`);
    writeFileSync(file, new Uint8Array(item.samples.buffer, item.samples.byteOffset, item.samples.byteLength));
    expectEqual('audio.wasm', item.name, reference, JSON.stringify(core.analyzeAudio(item.samples, item.sampleRate, item.source)));
    native.push(`audio ${item.sampleRate} ${item.source} ${file}`, `audio ${item.name}`);
    expected.push(reference);
  }

  return expected;
}

function mathSamples(): number[] {
  const rng = mulberry32(123);
  const edge = [0, -0, 1, -1, 0.5, 1.5, 2.5, 1e-7, 123456789.125, 0.1, 0.2, 0.30000000000000004, 5e-324, 4.35, 1.005, 2.675, 8.345, 100, 1000, 12345.6789];
  const random = Array.from({ length: 3000 }, () => (rng() - 0.5) * 10 ** Math.floor(rng() * 14 - 6));

  return [...edge, ...random];
}

type Probe = readonly [operation: number, x: number, y: number, z: number, group: string, label: string];

/** Ranges the core actually evaluates: unit-disc stick vectors, tone phase arguments (below 2π), amplitudes in (0, 1], 16-bit sensor values. */
function transcendentalProbes(): Probe[] {
  const rng = mulberry32(321);
  const unit = () => rng() * 2 - 1;
  const probes: Probe[] = [];

  for (let i = 0; i < 20000; i++) {
    const x = unit();
    const y = i % 5 === 0 ? Math.round(unit() * 255) / 127.5 - 1 : unit();
    const phase = rng() * 7;
    const amplitude = rng() ** (1 + (i % 9));
    probes.push([0, phase, 0, 0, 'math.cos', `x=${phase}`], [1, x, y, 0, 'math.atan2', `x=${x} y=${y}`], [2, amplitude, 0, 0, 'math.log10', `x=${amplitude}`], [3, x, y, 0, 'math.hypot2', `x=${x} y=${y}`]);
    const [sx, sy, sz] = [Math.round(unit() * 32768), Math.round(unit() * 32768), Math.round(rng() * 32767)];
    probes.push([6, sx, sy, sz, 'math.hypot3', `${sx},${sy},${sz}`]);
  }

  return probes;
}

function formatProbes(): Probe[] {
  return mathSamples().flatMap((x, index): Probe[] => [
    [4, x, 0, index % 4, 'math.round', `x=${x} d=${index % 4}`],
    [5, x, 0, 0, 'math.format', `x=${x}`],
    [5, Math.fround(x), 0, 0, 'math.format', `x=${x}/f32`],
  ]);
}

function v8Reference(probes: Probe[]): { values: string[]; v8: string; node: string } {
  const run = Bun.spawnSync(['node', join(ROOT, 'tools', 'v8-math.mjs')], { stdin: new Blob([JSON.stringify(probes.map(([operation, x, y, z]) => [operation, x, y, z]))]), stdout: 'pipe', stderr: 'pipe' });

  if (run.exitCode !== 0) throw new Error(`node (the V8 reference) failed: ${run.stderr.toString() || 'is node installed?'}`);

  return JSON.parse(run.stdout.toString());
}

function checkMath(core: CoreModule): string {
  const probes = [...transcendentalProbes(), ...formatProbes()];
  const reference = v8Reference(probes);

  for (const [index, [operation, x, y, z, group, label]] of probes.entries()) {
    const actual = operation === 5 ? core.formatNumber(x) : String(core.probe(operation, x, y, z));
    expectEqual(group, label, reference.values[index]!, actual);
  }

  return `node ${reference.node} / V8 ${reference.v8}`;
}

interface WasmArtifact { sha256: string; bytes: number; version: string }

function verifyManifest(): WasmArtifact {
  const bytes = readFileSync(WASM_FILE);
  const manifest: WasmArtifact = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  expectEqual('manifest', 'sha256', manifest.sha256, sha256);
  expectEqual('manifest', 'bytes', String(manifest.bytes), String(bytes.length));

  return { sha256, bytes: bytes.length, version: manifest.version };
}

async function runNative(native: Native, expectedByKind: Map<string, string[]>): Promise<string> {
  const exe = join(NATIVE_BUILD_DIR, process.platform === 'win32' ? 'dualsense-cli.exe' : 'dualsense-cli');

  if (!existsSync(exe)) throw new Error(`${exe} is missing. Run \`bun run native:build\` first, or pass --skip-native.`);

  const replies = await native.run(exe);
  const labels = native.labels();
  const kinds = labels.map((label) => label.split(' ')[0]!);
  const cursor = new Map<string, number>();

  for (const [index, reply] of replies.entries()) {
    const kind = kinds[index]!;
    const position = cursor.get(kind) ?? 0;
    cursor.set(kind, position + 1);
    const text = reply.startsWith('{') ? normalize(reply) : reply;
    expectEqual(`${kind}.native`, labels[index]!, expectedByKind.get(kind)![position]!, text);
  }

  return exe;
}

async function main(): Promise<void> {
  const manifest = verifyManifest();
  const core = CoreModule.instantiate(readFileSync(WASM_FILE));
  const native = new Native();
  const scenarios = [...fixtureScenarios(), ...syntheticScenarios(), ...randomScenarios()];
  const expectedByKind = new Map<string, string[]>();

  expectEqual('manifest', 'version', manifest.version, core.version());
  expectedByKind.set('parse', checkParse(core, native, scenarios));
  expectedByKind.set('diagnostics', checkDiagnostics(core, native, scenarios));
  expectedByKind.set('output', checkOutput(core, native));
  expectedByKind.set('audio', checkAudio(core, native));
  const mathReference = checkMath(core);

  const exe = skipNative ? null : await runNative(native, expectedByKind);
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const summary = { ok: mismatches.length === 0, checks: counts, mismatches: mismatches.slice(0, 50), mismatchCount: mismatches.length, wasm: manifest, nativeExecutable: exe, nativeSkipped: skipNative, scenarios: scenarios.length, mathReference };
  writeFileSync(join(ARTIFACT_DIR, 'parity.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.table(Object.entries(counts).map(([check, count]) => ({ check, count })));
  console.log(JSON.stringify({ ...summary, mismatches: undefined }, null, 2));

  if (mismatches.length > 0) {
    console.error(`${mismatches.length} parity mismatches. First:\n${mismatches.slice(0, 8).join('\n')}`);
    process.exit(1);
  }
}

await main();
