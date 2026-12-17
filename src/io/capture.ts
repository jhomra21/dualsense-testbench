import { fromHex, toHex } from '../protocol/output';
import type { RawReport } from '../protocol/types';
import { deviceInfo, type DeviceInfo, type Transport } from './transport';

export const CAPTURE_FORMAT = 'dualsense-testbench-capture';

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
  const c = json as Partial<CaptureFile> | null;
  if (!c || typeof c !== 'object' || c.format !== CAPTURE_FORMAT) throw new Error(`Not a ${CAPTURE_FORMAT} file.`);
  if (c.version !== 1) throw new Error(`Unsupported capture version ${String(c.version)}.`);
  if (!Array.isArray(c.reports) || c.reports.length === 0) throw new Error('Capture has no reports.');
  let last = -Infinity;
  for (const [i, r] of c.reports.entries()) {
    if (typeof r?.t !== 'number' || !Number.isFinite(r.t) || typeof r.hex !== 'string' || r.hex.length < 2) throw new Error(`Report ${i} is malformed.`);
    if (r.t < last) throw new Error(`Report ${i} has a timestamp earlier than the previous report.`);
    last = r.t;
    fromHex(r.hex);
  }
  return {
    format: CAPTURE_FORMAT, version: 1, name: c.name ?? 'capture', description: c.description ?? '', synthetic: c.synthetic === true, source: c.source ?? 'unknown',
    device: c.device ?? { vendorId: 0x054c, productId: 0x0ce6, productName: 'Unknown' }, phases: { buttonsStartMs: c.phases?.buttonsStartMs ?? null }, notes: c.notes ?? [], reports: c.reports,
  };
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
