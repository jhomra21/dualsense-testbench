import { analyzeSweep, type AudioResult } from '../audio/analysis';
import { runDiagnostics, type DiagnosticsInput, type DiagnosticsResult } from '../diagnostics/diagnostics';
import { activeProtocolCore } from '../protocol/core';
import { buildOutputReport, type OutputOptions } from '../protocol/output';
import type { RawReport } from '../protocol/types';

/** Raw frames let the wasm core re-parse the session itself; the parsed lists feed the TypeScript fallback. */
export interface DiagnosticsRequest extends DiagnosticsInput {
  frames: readonly RawReport[];
}

/** Prefer the verified wasm core; fall back to the TypeScript reference when it is not loaded or cannot hold the data. */
export function runDiagnosticsPreferCore(request: DiagnosticsRequest): DiagnosticsResult {
  return activeProtocolCore()?.diagnostics(request.frames, request.outputs, request.buttonsStartMs) ?? runDiagnostics(request);
}

export function analyzeSweepPreferCore(samples: Float32Array, sampleRate: number, source: AudioResult['source']): AudioResult {
  return activeProtocolCore()?.analyzeAudio(samples, sampleRate, source) ?? analyzeSweep(samples, sampleRate, source);
}

export function buildOutputPreferCore(options: OutputOptions): Uint8Array {
  return activeProtocolCore()?.buildOutput(options) ?? buildOutputReport(options);
}
