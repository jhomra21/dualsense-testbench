import type { AudioResult } from '../audio/analysis';
import type { DiagnosticsResult, OutputAttempt } from '../diagnostics/diagnostics';
import type { MicLed, OutputOptions, TriggerEffect } from './output';
import type { ParseResult, RawReport } from './types';

/** ABI revision this binding understands; core/dualsense_core.hpp `kAbiVersion` must match. */
export const CORE_ABI_VERSION = 2;

const OPTION_COUNT = 23;
const OUTPUT_LENGTH = 48;
const NO_ERROR_TEXT = 0xffffffff;
const NO_TRIGGER = [-1, 0, 0, 0] as const;
const MIC_LED_VALUE: Record<MicLed, number> = { off: 0, on: 1, pulse: 2 };
const TRANSPORT_INDEX: Record<OutputAttempt['transport'], number> = { webhid: 0, 'node-hid': 1, 'win32-hid': 2 };

type NumberFunction = (...args: number[]) => number;

function numberFunction(exports: WebAssembly.Exports, name: string): NumberFunction {
  const value = exports[name];

  if (!(value instanceof Function)) throw new Error(`The core does not export ${name}.`);

  // SAFETY: every core export is a plain numeric C ABI function documented in core/dualsense_core.hpp.
  return value as NumberFunction;
}

function triggerFields(effect: TriggerEffect | null): readonly number[] {
  if (effect === null) return NO_TRIGGER;

  switch (effect.mode) {
    case 'off': return [0, 0, 0, 0];
    case 'continuous': return [1, effect.start, effect.force, 0];
    case 'section': return [2, effect.start, effect.end, effect.force];
    case 'vibration': return [3, effect.frequency, effect.amplitude, effect.start];
  }
}

/** The 23 doubles the core reads from `ds_output_options`; shared with tools/parity.ts so the native CLI receives identical input. */
const lightbarFields = (options: OutputOptions): number[] => (options.lightbar ? [1, options.lightbar.r, options.lightbar.g, options.lightbar.b] : [0, 0, 0, 0]);

const playerLedFields = (options: OutputOptions): number[] => (options.playerLeds === null ? [0, 0] : [1, options.playerLeds]);

const audioFields = (options: OutputOptions): number[] => {
  const audio = options.audio;

  if (!audio) return [0, 0, 0, 0, 0, 0];

  return [1, audio.route === 'speaker' ? 1 : 0, audio.speakerVolume, audio.preampGain, audio.micVolume === null ? 0 : 1, audio.micVolume ?? 0];
};

export function outputOptionValues(options: OutputOptions): number[] {
  return [
    options.rumbleLeft, options.rumbleRight,
    ...lightbarFields(options), ...playerLedFields(options),
    options.micLed === null ? -1 : MIC_LED_VALUE[options.micLed],
    ...triggerFields(options.leftTrigger), ...triggerFields(options.rightTrigger),
    ...audioFields(options),
  ];
}

/**
 * Typed view of the standalone wasm module built from core/*.cpp. It holds no UI state and
 * performs no I/O; callers decide whether to fall back to the TypeScript implementation.
 */
export class CoreModule {
  private readonly memory: WebAssembly.Memory;
  private readonly fn: Record<string, NumberFunction> = {};
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private syncedFrames: readonly RawReport[] | null = null;
  private syncedCount = 0;

  private constructor(exports: WebAssembly.Exports, names: readonly string[]) {
    const memory = exports['memory'];

    if (!(memory instanceof WebAssembly.Memory)) throw new Error('The core does not export its memory.');
    this.memory = memory;

    for (const name of names) this.fn[name] = numberFunction(exports, name);
  }

  static instantiate(bytes: BufferSource): CoreModule {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
    const names = Object.keys(instance.exports).filter((name) => name.startsWith('ds_'));
    const core = new CoreModule(instance.exports, names);

    if (core.call('ds_abi_version') !== CORE_ABI_VERSION) throw new Error(`Core ABI ${core.call('ds_abi_version')} does not match binding ABI ${CORE_ABI_VERSION}.`);

    return core;
  }

  private call(name: string, ...args: number[]): number {
    const fn = this.fn[name];

    if (!fn) throw new Error(`The core does not export ${name}.`);

    return fn(...args);
  }

  private bytes(pointer: number, length: number): Uint8Array {
    return new Uint8Array(this.memory.buffer, pointer, length);
  }

  private resultText(pointer: number): string {
    return this.decoder.decode(this.bytes(pointer, this.call('ds_result_length')));
  }

  private cString(pointer: number): string {
    const view = this.bytes(pointer, this.memory.buffer.byteLength - pointer);
    const end = view.indexOf(0);

    return this.decoder.decode(view.subarray(0, end < 0 ? view.length : end));
  }

  version(): string {
    return this.cString(this.call('ds_core_version'));
  }

  parse(raw: RawReport): ParseResult {
    const length = raw.data.length;

    if (length <= this.call('ds_input_capacity')) this.bytes(this.call('ds_input_buffer'), length).set(raw.data);

    // SAFETY: the core returns the JSON encoding of ParseResult documented in core/dualsense_core.hpp.
    return JSON.parse(this.resultText(this.call('ds_parse_json_buffer', raw.reportId, length, raw.t))) as ParseResult;
  }

  buildOutput(options: OutputOptions): Uint8Array {
    const values = new Float64Array(this.memory.buffer, this.call('ds_output_options'), OPTION_COUNT);
    values.set(outputOptionValues(options));

    return this.bytes(this.call('ds_build_output'), OUTPUT_LENGTH).slice();
  }

  /**
   * Runs the core diagnostics over the session's raw frames. The core session mirrors `frames`
   * incrementally: appended frames are pushed once, and a different array (a session reset)
   * starts over. Returns null when the core cannot hold the session.
   */
  diagnostics(frames: readonly RawReport[], outputs: readonly OutputAttempt[], buttonsStartMs: number | null): DiagnosticsResult | null {
    if (this.syncedFrames !== frames || this.syncedCount > frames.length) {
      this.call('ds_session_reset');
      this.syncedFrames = frames;
      this.syncedCount = 0;
    }

    if (!this.pushFrames(frames)) {
      this.syncedFrames = null;

      return null;
    }

    this.call('ds_session_clear_outputs');

    for (const attempt of outputs) {
      if (!this.recordOutput(attempt)) return null;
    }

    this.call('ds_session_set_buttons_start', buttonsStartMs === null ? 0 : 1, buttonsStartMs ?? 0);

    // SAFETY: the core returns the JSON encoding of DiagnosticsResult documented in core/dualsense_core.hpp.
    return JSON.parse(this.resultText(this.call('ds_diagnostics_json'))) as DiagnosticsResult;
  }

  private pushFrames(frames: readonly RawReport[]): boolean {
    const capacity = this.call('ds_input_capacity');
    const input = this.call('ds_input_buffer');

    for (let index = this.syncedCount; index < frames.length; index++) {
      const frame = frames[index]!;

      if (frame.data.length > capacity) return false;
      this.bytes(input, frame.data.length).set(frame.data);

      if (this.call('ds_session_push', frame.reportId, frame.data.length, frame.t) === 0) return false;
      this.syncedCount = index + 1;
    }

    return true;
  }

  private recordOutput(attempt: OutputAttempt): boolean {
    const text = attempt.error === undefined ? null : this.encoder.encode(attempt.error);

    if (text !== null && text.length > this.call('ds_input_capacity')) return false;

    if (text !== null) this.bytes(this.call('ds_input_buffer'), text.length).set(text);
    this.call('ds_session_record_output', attempt.result === 'accepted' ? 1 : 0, TRANSPORT_INDEX[attempt.transport], text === null ? NO_ERROR_TEXT : text.length);

    return true;
  }

  /** Returns null when the recording does not fit the core's fixed audio buffer. */
  analyzeAudio(samples: Float32Array, sampleRate: number, source: AudioResult['source']): AudioResult | null {
    if (samples.length > this.call('ds_audio_capacity') || !(sampleRate > 0)) return null;
    new Float32Array(this.memory.buffer, this.call('ds_audio_buffer'), samples.length).set(samples);
    const pointer = this.call('ds_audio_analyze_json', samples.length, sampleRate, source === 'device' ? 1 : 0);
    const text = this.resultText(pointer);

    // SAFETY: the core returns the JSON encoding of AudioResult documented in core/dualsense_core.hpp.
    return text === '' ? null : JSON.parse(text) as AudioResult;
  }

  /** Test hook: 0 cos, 1 atan2(x, y), 2 log10, 3 hypot(x, y), 4 Number(x.toFixed(digits)), 6 hypot(x, y, digits). */
  probe(operation: number, x: number, y = 0, digits = 0): number {
    return this.call('ds_probe', operation, x, y, digits);
  }

  /** Test hook: the core's own String(number) formatting. */
  formatNumber(x: number): string {
    return this.resultText(this.call('ds_probe', 5, x, 0, 0));
  }
}
