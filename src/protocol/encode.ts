import { BUTTON_BITS, BUTTON_IDS, USB_INPUT, type ButtonId } from './constants';
import type { Dpad, Vec3 } from './types';

/** Inverse of the parser. Only used to author synthetic fixtures; it shares the provisional layout, so it proves nothing about real hardware. */
export interface InputState {
  seq: number;
  lx: number; ly: number; rx: number; ry: number; l2: number; r2: number;
  pressed: ReadonlySet<ButtonId>;
  gyro: Vec3; accel: Vec3; sensorTimestamp: number;
  touch: { x: number; y: number } | null;
  statusByte: number;
}

const HAT: Record<Dpad, number> = { N: 0, NE: 1, E: 2, SE: 3, S: 4, SW: 5, W: 6, NW: 7, none: 8 };

const DPAD_BY_DIRECTIONS = new Map<string, Dpad>([
  ['N', 'N'], ['NE', 'NE'], ['E', 'E'], ['SE', 'SE'], ['S', 'S'], ['SW', 'SW'], ['W', 'W'], ['NW', 'NW'], ['', 'none'],
]);

function encodeDpad(pressed: ReadonlySet<ButtonId>): number {
  const vertical = pressed.has('up') ? 'N' : pressed.has('down') ? 'S' : '';
  const horizontal = pressed.has('left') ? 'W' : pressed.has('right') ? 'E' : '';

  return HAT[DPAD_BY_DIRECTIONS.get(vertical + horizontal) ?? 'none'];
}

function encodeButtons(buffer: Uint8Array, pressed: ReadonlySet<ButtonId>): void {
  for (const id of BUTTON_IDS) {
    if (id === 'up' || id === 'down' || id === 'left' || id === 'right') continue;
    const [offset, mask] = BUTTON_BITS[id];

    if (pressed.has(id)) buffer[offset]! |= mask;
  }
}

/** Returns the report payload WITHOUT the report ID, like WebHID delivers it. */
export function encodeUsbInput(s: InputState): Uint8Array {
  const b = new Uint8Array(USB_INPUT.length);
  b[USB_INPUT.leftX] = s.lx; b[USB_INPUT.leftY] = s.ly; b[USB_INPUT.rightX] = s.rx; b[USB_INPUT.rightY] = s.ry;
  b[USB_INPUT.l2] = s.l2; b[USB_INPUT.r2] = s.r2; b[USB_INPUT.seq] = s.seq & 0xff;
  b[USB_INPUT.buttons0] = encodeDpad(s.pressed);
  encodeButtons(b, s.pressed);

  const view = new DataView(b.buffer);
  view.setInt16(USB_INPUT.gyro, s.gyro.x, true); view.setInt16(USB_INPUT.gyro + 2, s.gyro.y, true); view.setInt16(USB_INPUT.gyro + 4, s.gyro.z, true);
  view.setInt16(USB_INPUT.accel, s.accel.x, true); view.setInt16(USB_INPUT.accel + 2, s.accel.y, true); view.setInt16(USB_INPUT.accel + 4, s.accel.z, true);
  view.setUint32(USB_INPUT.sensorTimestamp, s.sensorTimestamp >>> 0, true);
  b[USB_INPUT.touch0] = s.touch ? 0x01 : 0x80; b[USB_INPUT.touch1] = 0x80;

  if (s.touch) {
    b[USB_INPUT.touch0 + 1] = s.touch.x & 0xff;
    b[USB_INPUT.touch0 + 2] = ((s.touch.x >> 8) & 0x0f) | ((s.touch.y & 0x0f) << 4);
    b[USB_INPUT.touch0 + 3] = (s.touch.y >> 4) & 0xff;
  }

  b[USB_INPUT.status] = s.statusByte;

  return b.slice(1);
}
