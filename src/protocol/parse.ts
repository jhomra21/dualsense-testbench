import { BT_INPUT, BUTTON_BITS, CHARGE_CODES, DPAD_NEUTRAL, JACK_BITS, USB_INPUT, type ButtonId } from './constants';
import type { Battery, Dpad, JackState, ParseResult, ParsedReport, RawReport, TouchPoint } from './types';
import { parseWithProtocolCore } from './core';

const HAT: Dpad[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const BUTTON_BIT_IDS = ['square', 'cross', 'circle', 'triangle', 'l1', 'r1', 'l2', 'r2', 'create', 'options', 'l3', 'r3', 'ps', 'touchpad', 'mute'] as const;

const BUTTONS_BY_DPAD: Record<Dpad, readonly ButtonId[]> = {
  N: ['up'], NE: ['up', 'right'], E: ['right'], SE: ['down', 'right'],
  S: ['down'], SW: ['down', 'left'], W: ['left'], NW: ['up', 'left'], none: [],
};

const BT_HINT = 'Connect the controller with a USB cable; this bench decodes USB reports only.';

export function withReportId(reportId: number, data: Uint8Array): Uint8Array {
  const full = new Uint8Array(data.length + 1);
  full[0] = reportId;
  full.set(data, 1);

  return full;
}

function decodeBattery(status: number): Battery {
  const nibble = status & 0x0f;
  const chargeCode = status >> 4;

  switch (chargeCode) {
    case CHARGE_CODES.discharging: return { nibble, chargeCode, percent: Math.min(nibble * 10 + 5, 100), state: 'discharging' };
    case CHARGE_CODES.charging: return { nibble, chargeCode, percent: Math.min(nibble * 10 + 5, 100), state: 'charging' };
    case CHARGE_CODES.full: return { nibble, chargeCode, percent: 100, state: 'full' };
    case CHARGE_CODES.voltageOrTempOutOfRange:
    case CHARGE_CODES.temperatureError:
    case CHARGE_CODES.chargingError: return { nibble, chargeCode, percent: null, state: 'error' };
    default: return { nibble, chargeCode, percent: null, state: 'unknown' };
  }
}

function decodeJack(status: number): JackState {
  return { headphones: (status & JACK_BITS.headphones) !== 0, microphone: (status & JACK_BITS.microphone) !== 0, micMuted: (status & JACK_BITS.micMuted) !== 0 };
}

function decodeTouch(b: Uint8Array, o: number): TouchPoint {
  return { active: (b[o]! & 0x80) === 0, id: b[o]! & 0x7f, x: b[o + 1]! | ((b[o + 2]! & 0x0f) << 8), y: (b[o + 2]! >> 4) | (b[o + 3]! << 4) };
}

export function parseInputReport(raw: RawReport): ParseResult {
  const sharedResult = parseWithProtocolCore(raw);

  if (sharedResult) return sharedResult;

  const failure = validateSignature(raw);

  if (failure) return { ok: false, ...failure };

  return { ok: true, report: decodeUsbReport(raw) };
}

function validateSignature(raw: RawReport): { reason: 'bluetooth' | 'unsupported-id' | 'wrong-length'; message: string } | null {
  const length = raw.data.length + 1;

  if (raw.reportId === BT_INPUT.fullReportId || (raw.reportId === USB_INPUT.reportId && length === BT_INPUT.simpleLength)) {
    return { reason: 'bluetooth', message: `Bluetooth-format report (ID 0x${raw.reportId.toString(16).padStart(2, '0')}, ${length} bytes) received. ${BT_HINT}` };
  }

  if (raw.reportId !== USB_INPUT.reportId) {
    return { reason: 'unsupported-id', message: `Unsupported input report ID 0x${raw.reportId.toString(16).padStart(2, '0')}. ${BT_HINT}` };
  }

  if (length !== USB_INPUT.length) {
    return { reason: 'wrong-length', message: `USB input report should be ${USB_INPUT.length} bytes including ID but was ${length}. ${BT_HINT}` };
  }

  return null;
}

function decodeUsbReport(raw: RawReport): ParsedReport {

  const b = withReportId(raw.reportId, raw.data);
  const view = new DataView(b.buffer);

  const report: ParsedReport = {
    t: raw.t,
    seq: b[USB_INPUT.seq]!,
    lx: b[USB_INPUT.leftX]!, ly: b[USB_INPUT.leftY]!, rx: b[USB_INPUT.rightX]!, ry: b[USB_INPUT.rightY]!,
    l2: b[USB_INPUT.l2]!, r2: b[USB_INPUT.r2]!,
    ...decodeButtonFields(b),
    gyro: decodeVector(view, USB_INPUT.gyro),
    accel: decodeVector(view, USB_INPUT.accel),
    sensorTimestamp: view.getUint32(USB_INPUT.sensorTimestamp, true),
    touch: [decodeTouch(b, USB_INPUT.touch0), decodeTouch(b, USB_INPUT.touch1)],
    battery: decodeBattery(b[USB_INPUT.status]!),
    jack: decodeJack(b[USB_INPUT.status1]!),
  };

  return report;
}

function decodeButtonFields(bytes: Uint8Array): Pick<ParsedReport, 'dpad' | 'buttons'> {
  const hat = bytes[USB_INPUT.buttons0]! & 0x0f;
  const dpad: Dpad = hat >= DPAD_NEUTRAL ? 'none' : HAT[hat]!;

  const buttons: Record<ButtonId, boolean> = {
    up: false, down: false, left: false, right: false,
    square: false, cross: false, circle: false, triangle: false,
    l1: false, r1: false, l2: false, r2: false,
    create: false, options: false, l3: false, r3: false,
    ps: false, touchpad: false, mute: false,
  };

  for (const id of BUTTONS_BY_DPAD[dpad]) buttons[id] = true;

  for (const id of BUTTON_BIT_IDS) {
    const [offset, mask] = BUTTON_BITS[id];
    buttons[id] = (bytes[offset]! & mask) !== 0;
  }

  return { dpad, buttons };
}

function decodeVector(view: DataView, offset: number): ParsedReport['gyro'] {
  return {
    x: view.getInt16(offset, true),
    y: view.getInt16(offset + 2, true),
    z: view.getInt16(offset + 4, true),
  };
}