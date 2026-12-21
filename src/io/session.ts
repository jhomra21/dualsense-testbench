import { runDiagnostics, type DiagnosticsResult, type OutputAttempt } from '../diagnostics/diagnostics';
import { parseInputReport } from '../protocol/parse';
import type { FirmwareInfo } from '../protocol/firmware';
import type { ParsedReport, RawReport } from '../protocol/types';
import type { DeviceInfo } from './transport';

export type SessionSource = 'none' | 'webhid' | 'bridge' | 'node-hid' | 'fixture' | 'import';

export interface SessionMeta {
  source: SessionSource;
  /** Set only from a capture file's own flag. Live sources cannot prove they are real hardware. */
  synthetic: boolean;
  name: string;
  device: DeviceInfo | null;
  firmware: FirmwareInfo | null;
  firmwareError: string | null;
  startedAt: string;
}

const EMPTY_META = (): SessionMeta => ({ source: 'none', synthetic: false, name: '', device: null, firmware: null, firmwareError: null, startedAt: new Date().toISOString() });
const MAX_FRAMES = 200_000;

/** Single pipeline: raw report -> parser -> timestamped ParsedReport stream -> pure diagnostics. */
export class Session {
  meta: SessionMeta = EMPTY_META();
  frames: RawReport[] = [];
  reports: ParsedReport[] = [];
  rejected: { t: number; reason: string; message: string }[] = [];
  outputs: OutputAttempt[] = [];
  markers: string[] = [];
  buttonsStartMs: number | null = null;
  latest: ParsedReport | undefined;
  truncated = false;
  private t0: number | null = null;
  private listeners = new Set<(kind: 'report' | 'change', report?: ParsedReport) => void>();

  reset(meta: Partial<SessionMeta> = {}, buttonsStartMs: number | null = null): void {
    this.meta = { ...EMPTY_META(), ...meta };
    this.frames = []; this.reports = []; this.rejected = []; this.outputs = []; this.markers = []; this.latest = undefined;
    this.buttonsStartMs = buttonsStartMs; this.truncated = false; this.t0 = null;
    this.emit();
  }

  ingest(raw: RawReport): void {
    this.t0 ??= raw.t;
    const frame = { ...raw, t: raw.t - this.t0 };
    const result = parseInputReport(frame);

    if (this.frames.length < MAX_FRAMES) {
      this.frames.push(frame);

      if (result.ok) this.reports.push(result.report);
      else this.rejected.push({ t: frame.t, reason: result.reason, message: result.message });
    } else this.truncated = true;

    if (result.ok) this.latest = result.report;
    this.emit('report', result.ok ? result.report : undefined);
  }

  markButtonsStart(): void { this.buttonsStartMs = this.reports.at(-1)?.t ?? 0; this.emit(); }
  addMarker(label: string): void { this.markers.push(`${(this.reports.at(-1)?.t ?? 0).toFixed(1)} ms · ${label}`); this.emit(); }
  recordOutput(attempt: OutputAttempt): void { this.outputs.push(attempt); this.emit(); }
  setFirmware(firmware: FirmwareInfo | null, error: string | null): void { this.meta = { ...this.meta, firmware, firmwareError: error }; this.emit(); }

  subscribe(listener: (kind: 'report' | 'change', report?: ParsedReport) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }
  private emit(kind: 'report' | 'change' = 'change', report?: ParsedReport): void { this.listeners.forEach((listener) => listener(kind, report)); }

  diagnostics(): DiagnosticsResult {
    return runDiagnostics({ reports: this.reports, rejected: this.rejected, outputs: this.outputs, buttonsStartMs: this.buttonsStartMs });
  }
}
