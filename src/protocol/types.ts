import type { ButtonId } from './constants';

/** One report as delivered by a transport. `data` excludes the report ID (same as WebHID's HIDInputReportEvent.data). `t` is milliseconds on a monotonic clock. */
export interface RawReport { t: number; reportId: number; data: Uint8Array }

export type Dpad = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW' | 'none';

export interface Vec3 { x: number; y: number; z: number }

export interface TouchPoint { active: boolean; id: number; x: number; y: number }

export type BatteryState = 'discharging' | 'charging' | 'full' | 'error' | 'unknown';

export interface Battery { nibble: number; chargeCode: number; percent: number | null; state: BatteryState }

/** Audio jack state from the input report's second status byte (USB only). */
export interface JackState { headphones: boolean; microphone: boolean; micMuted: boolean }

export interface ParsedReport {
  t: number;
  seq: number;
  lx: number; ly: number; rx: number; ry: number;
  l2: number; r2: number;
  dpad: Dpad;
  buttons: Record<ButtonId, boolean>;
  gyro: Vec3;
  accel: Vec3;
  sensorTimestamp: number;
  touch: [TouchPoint, TouchPoint];
  battery: Battery;
  jack: JackState;
}

export type ParseFailure = 'bluetooth' | 'wrong-length' | 'unsupported-id';

export type ParseResult = { ok: true; report: ParsedReport } | { ok: false; reason: ParseFailure; message: string };
