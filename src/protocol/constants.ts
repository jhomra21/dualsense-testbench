/**
 * PROVISIONAL DualSense / DualSense Edge report layout.
 *
 * Sony has not published a complete public HID spec. Offsets, bit masks, battery codes, output flags and
 * trigger-effect bytes below come from the Linux kernel driver (drivers/hid/hid-playstation.c:
 * struct dualsense_input_report, dualsense_output_report_common, DS_* flags) and community reverse-engineering
 * notes (e.g. pydualsense, DualSenseX trigger-effect tables). They have NOT been verified against real hardware
 * by this project. All offsets index a buffer whose byte 0 is the HID report ID.
 */
export const SONY_VENDOR_ID = 0x054c;
export const DUALSENSE_PRODUCT_ID = 0x0ce6;
export const DUALSENSE_EDGE_PRODUCT_ID = 0x0df2;

export const HID_FILTERS: { vendorId: number; productId: number }[] = [
  { vendorId: SONY_VENDOR_ID, productId: DUALSENSE_PRODUCT_ID },
  { vendorId: SONY_VENDOR_ID, productId: DUALSENSE_EDGE_PRODUCT_ID },
];

export function modelName(productId: number): string {
  if (productId === DUALSENSE_EDGE_PRODUCT_ID) return 'DualSense Edge';

  if (productId === DUALSENSE_PRODUCT_ID) return 'DualSense';

  return `Unknown (0x${productId.toString(16).padStart(4, '0')})`;
}

export const USB_INPUT = {
  reportId: 0x01,
  length: 64,
  leftX: 1, leftY: 2, rightX: 3, rightY: 4, l2: 5, r2: 6,
  seq: 7,
  buttons0: 8, buttons1: 9, buttons2: 10,
  gyro: 16, accel: 22, sensorTimestamp: 28,
  touch0: 33, touch1: 37,
  status: 53,
  /** Linux DS_STATUS1_*: bit 0 headphones plugged, bit 1 microphone plugged, bit 2 mic muted. */
  status1: 54,
} as const;

export const JACK_BITS = { headphones: 0x01, microphone: 0x02, micMuted: 0x04 } as const;

/** Bluetooth full report (ID 0x31, 78 bytes) and the 10-byte simple report (ID 0x01) are NOT decoded. */
export const BT_INPUT = { fullReportId: 0x31, fullLength: 78, simpleLength: 10 } as const;

export const TOUCHPAD = { width: 1920, height: 1080 } as const;

export const BUTTON_IDS = [
  'up', 'down', 'left', 'right',
  'square', 'cross', 'circle', 'triangle',
  'l1', 'r1', 'l2', 'r2',
  'create', 'options', 'l3', 'r3',
  'ps', 'touchpad', 'mute',
] as const;

export type ButtonId = (typeof BUTTON_IDS)[number];

export const BUTTON_LABELS: Record<ButtonId, string> = {
  up: 'D-pad Up', down: 'D-pad Down', left: 'D-pad Left', right: 'D-pad Right',
  square: 'Square', cross: 'Cross', circle: 'Circle', triangle: 'Triangle',
  l1: 'L1', r1: 'R1', l2: 'L2 (digital)', r2: 'R2 (digital)',
  create: 'Create', options: 'Options', l3: 'L3', r3: 'R3',
  ps: 'PS', touchpad: 'Touchpad click', mute: 'Mic mute',
};

/** [byte offset, bit mask] for each non-dpad button. The D-pad is a 4-bit hat in buttons0 (0=N .. 7=NW, 8+=released). */
export const BUTTON_BITS: Record<Exclude<ButtonId, 'up' | 'down' | 'left' | 'right'>, readonly [number, number]> = {
  square: [USB_INPUT.buttons0, 0x10], cross: [USB_INPUT.buttons0, 0x20],
  circle: [USB_INPUT.buttons0, 0x40], triangle: [USB_INPUT.buttons0, 0x80],
  l1: [USB_INPUT.buttons1, 0x01], r1: [USB_INPUT.buttons1, 0x02],
  l2: [USB_INPUT.buttons1, 0x04], r2: [USB_INPUT.buttons1, 0x08],
  create: [USB_INPUT.buttons1, 0x10], options: [USB_INPUT.buttons1, 0x20],
  l3: [USB_INPUT.buttons1, 0x40], r3: [USB_INPUT.buttons1, 0x80],
  ps: [USB_INPUT.buttons2, 0x01], touchpad: [USB_INPUT.buttons2, 0x02], mute: [USB_INPUT.buttons2, 0x04],
};

export const DPAD_NEUTRAL = 8;

/** Status byte: low nibble battery data, high nibble charge state (Linux DS_STATUS_CHARGING_*). */
export const CHARGE_CODES = { discharging: 0x0, charging: 0x1, full: 0x2, voltageOrTempOutOfRange: 0xa, temperatureError: 0xb, chargingError: 0xf } as const;

export const USB_OUTPUT = {
  reportId: 0x02,
  length: 48,
  validFlag0: 1, validFlag1: 2,
  motorRight: 3, motorLeft: 4,
  speakerVolume: 6, micVolume: 7, audioControl: 8,
  micLed: 9,
  rightTrigger: 11, leftTrigger: 22, triggerEffectLength: 11,
  audioControl2: 38,
  validFlag2: 39,
  lightbarSetup: 42, playerLeds: 44,
  lightbarR: 45, lightbarG: 46, lightbarB: 47,
} as const;

export const OUTPUT_FLAGS = {
  flag0CompatibleVibration: 0x01, flag0HapticsSelect: 0x02, flag0RightTrigger: 0x04, flag0LeftTrigger: 0x08,
  flag0SpeakerVolume: 0x20, flag0MicVolume: 0x40, flag0AudioControl: 0x80,
  flag1MicLed: 0x01, flag1Lightbar: 0x04, flag1PlayerLeds: 0x10, flag1AudioControl2: 0x80,
  flag2LightbarSetup: 0x02,
} as const;

/**
 * Audio fields from Linux hid-playstation.c (dualsense_output_report_common). Output path select is bits 5:4 of audio_control:
 * 0 sends L+R to headphones and mutes the speaker, 3 sends the right channel to the speaker. The driver notes the speaker volume
 * range "seems to be" 0x3D..0x64 and uses preamp gain 2 (+6 dB). Mic volume range is 0x00..0x40.
 */
export const AUDIO = { pathHeadphones: 0x00, pathSpeaker: 0x30, speakerVolumeMin: 0x3d, speakerVolumeMax: 0x64, preampMask: 0x07, micVolumeMax: 0x40 } as const;

/** Community-documented trigger effect mode bytes. Parameter order is unverified and may differ per firmware. */
export const TRIGGER_MODES = { off: 0x00, continuous: 0x01, section: 0x02, vibration: 0x06 } as const;

/** Feature report 0x20: firmware info (Linux dualsense_get_firmware_info). WebHID strips the ID byte, so offsets are minus one. */
export const FIRMWARE_FEATURE = { reportId: 0x20, hardwareVersion: 23, firmwareVersion: 27 } as const;
