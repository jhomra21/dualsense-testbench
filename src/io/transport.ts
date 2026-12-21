import { modelName } from '../protocol/constants';
import type { RawReport } from '../protocol/types';

export interface DeviceInfo { vendorId: number; productId: number; productName: string; model: string }

export const deviceInfo = (vendorId: number, productId: number, productName: string): DeviceInfo => ({ vendorId, productId, productName, model: modelName(productId) });

export type TransportKind = 'webhid' | 'bridge' | 'node-hid' | 'fixture';

/** Every input source (WebHID, local bridge, node-hid, JSON replay) implements this and feeds the same parser pipeline. */
export interface Transport {
  readonly kind: TransportKind;
  readonly device: DeviceInfo;
  start(onReport: (report: RawReport) => void): Promise<void>;
  stop(): Promise<void>;
  /** Full output report including the report ID in byte 0. Resolves when the transport accepted the write. */
  sendOutput(report: Uint8Array): Promise<void>;
  /** Feature report 0x20 payload without its ID, or null when unsupported. */
  readFirmware(): Promise<Uint8Array | null>;
}
