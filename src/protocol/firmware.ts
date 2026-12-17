import { FIRMWARE_FEATURE } from './constants';

export interface FirmwareInfo { buildDate: string; buildTime: string; hardwareVersion: string; firmwareVersion: string; source: string }

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to).filter((c) => c >= 0x20 && c < 0x7f));

/** `data` is feature report 0x20 without its ID byte. Layout is provisional (Linux hid-playstation). */
export function decodeFirmware(data: Uint8Array): FirmwareInfo | null {
  if (data.length < FIRMWARE_FEATURE.firmwareVersion + 4) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const hex = (n: number) => `0x${n.toString(16).padStart(8, '0')}`;

  return {
    buildDate: ascii(data, 0, 11).trim(), buildTime: ascii(data, 11, 19).trim(),
    hardwareVersion: hex(v.getUint32(FIRMWARE_FEATURE.hardwareVersion, true)), firmwareVersion: hex(v.getUint32(FIRMWARE_FEATURE.firmwareVersion, true)),
    source: 'feature report 0x20 (provisional layout)',
  };
}
