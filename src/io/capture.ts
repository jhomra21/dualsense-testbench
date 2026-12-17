import { Schema } from 'effect';
import { fromHex, toHex } from '../protocol/output';
import type { RawReport } from '../protocol/types';
import { deviceInfo, type DeviceInfo, type Transport } from './transport';

export const CAPTURE_FORMAT = 'dualsense-testbench-capture';
const deviceSchema = Schema.Struct({ vendorId: Schema.Number, productId: Schema.Number, productName: Schema.String });
const reportSchema = Schema.Struct({ t: Schema.Number, hex: Schema.String });

const captureSchema = Schema.Struct({
  format: Schema.Literal(CAPTURE_FORMAT),
  version: Schema.Literal(1),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  synthetic: Schema.optional(Schema.Boolean),
  source: Schema.optional(Schema.String),
  device: Schema.optional(deviceSchema),
  phases: Schema.optional(Schema.Struct({ buttonsStartMs: Schema.NullOr(Schema.Number) })),
  notes: Schema.optional(Schema.Array(Schema.String)),
  reports: Schema.Array(reportSchema),
});

type DecodedCapture = Schema.Schema.Type<typeof captureSchema>;

/** Timestamped raw reports. `hex` includes the report ID byte. `t` is milliseconds from the first report. */
export interface CaptureFile {
  format: typeof CAPTURE_FORMAT;
  version: 1;
  name: string;
  description: string;
  /** True only for files made by tools/make-fixtures.ts. Real captures must never set this. */
  synthetic: boolean;
  source: string;
  device: { vendorId: number; productId: number; productName: string };
  phases: { buttonsStartMs: number | null };
  notes: string[];
  reports: { t: number; hex: string }[];
}

export function framesToCapture(frames: RawReport[], meta: Omit<CaptureFile, 'format' | 'version' | 'reports'>): CaptureFile {
  return { format: CAPTURE_FORMAT, version: 1, ...meta, reports: frames.map((f) => ({ t: Math.round(f.t * 1000) / 1000, hex: toHex(Uint8Array.of(f.reportId, ...f.data)) })) };
}

export function capturedFrames(capture: CaptureFile): RawReport[] {
  return capture.reports.map(({ t, hex }) => {
    const bytes = fromHex(hex);

    return { t, reportId: bytes[0]!, data: bytes.slice(1) };
  });
}

export function parseCapture(text: string): CaptureFile {
  let json: unknown;

  try { json = JSON.parse(text); } catch { throw new Error('Capture is not valid JSON.'); }

  const c = Schema.decodeUnknownSync(captureSchema)(json);

  validateReports(c.reports);

  return {
    format: CAPTURE_FORMAT, version: 1, name: c.name ?? 'capture', description: c.description ?? '', synthetic: c.synthetic ?? false, source: c.source ?? 'unknown',
    device: c.device ?? { vendorId: 0x054c, productId: 0x0ce6, productName: 'Unknown' }, phases: { buttonsStartMs: c.phases?.buttonsStartMs ?? null }, notes: Array.from(c.notes ?? []), reports: Array.from(c.reports),
  };
}

function validateReports(reports: DecodedCapture['reports']): void {
  if (reports.length === 0) throw new Error('Capture has no reports.');

  let previous = -Infinity;

  for (const [index, report] of reports.entries()) {
    if (!Number.isFinite(report.t) || report.hex.length < 2) throw new Error(`Report ${index} is malformed.`);

    if (report.t < previous) throw new Error(`Report ${index} has a timestamp earlier than the previous report.`);
    previous = report.t;
    fromHex(report.hex);
  }
}

/** Plays a capture through the same pipeline as a live device, keeping the recorded timestamps. No device is involved. */
export class FakeTransport implements Transport {
  readonly kind = 'fixture' as const;
  readonly device: DeviceInfo;
  private cancelled = false;
  constructor(private readonly capture: CaptureFile, private readonly realtime = false) {
    this.device = deviceInfo(capture.device.vendorId, capture.device.productId, capture.device.productName);
  }
  async start(onReport: (report: RawReport) => void): Promise<void> {
    this.cancelled = false;
    const frames = capturedFrames(this.capture);
    const began = performance.now();

    for (let i = 0; i < frames.length && !this.cancelled; i++) {
      const frame = frames[i]!;

      if (this.realtime) {
        const wait = frame.t - (performance.now() - began);

        if (wait > 1) await new Promise((r) => setTimeout(r, wait));
      } else if (i % 400 === 399) await new Promise((r) => setTimeout(r, 0));
      onReport(frame);
    }
  }
  async stop(): Promise<void> { this.cancelled = true; }
  async sendOutput(): Promise<void> { throw new Error('Replay has no device to send to.'); }
  async readFirmware(): Promise<Uint8Array | null> { return null; }
}
