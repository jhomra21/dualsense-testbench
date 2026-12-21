import { AUDIO, OUTPUT_FLAGS, TRIGGER_MODES, USB_OUTPUT } from './constants';

export type TriggerEffect =
  | { mode: 'off' }
  | { mode: 'continuous'; start: number; force: number }
  | { mode: 'section'; start: number; end: number; force: number }
  | { mode: 'vibration'; frequency: number; amplitude: number; start: number };

export type MicLed = 'off' | 'on' | 'pulse';

const MIC_LED_REPORT_VALUE: Record<MicLed, number> = { off: 0, on: 1, pulse: 2 };

export type AudioRoute = 'speaker' | 'headphones';

/** Audio routing and gain (Linux hid-playstation.c layout; not yet confirmed on hardware by this project). */
export interface AudioOutput {
  route: AudioRoute;
  /** Raw speaker volume byte; the driver suggests 0x3D..0x64. */
  speakerVolume: number;
  /** Speaker preamp gain, 3 bits (the driver uses 2 for +6 dB). */
  preampGain: number;
  /** Raw mic volume 0x00..0x40, or null to leave it unchanged. */
  micVolume: number | null;
}

export interface OutputOptions {
  rumbleLeft: number; rumbleRight: number;
  lightbar: { r: number; g: number; b: number } | null;
  /** 5-bit mask, bit 0 = leftmost LED. */
  playerLeds: number | null;
  micLed: MicLed | null;
  leftTrigger: TriggerEffect | null;
  rightTrigger: TriggerEffect | null;
  audio: AudioOutput | null;
}

export const IDLE_OUTPUT: OutputOptions = {
  rumbleLeft: 0, rumbleRight: 0, lightbar: null, playerLeds: null, micLed: null, leftTrigger: { mode: 'off' }, rightTrigger: { mode: 'off' }, audio: null,
};

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(v) ? v : 0)));

function encodeTrigger(e: TriggerEffect): number[] {
  switch (e.mode) {
    case 'off': return [TRIGGER_MODES.off];
    case 'continuous': return [TRIGGER_MODES.continuous, byte(e.start), byte(e.force)];
    case 'section': return [TRIGGER_MODES.section, byte(e.start), byte(e.end), byte(e.force)];
    case 'vibration': return [TRIGGER_MODES.vibration, byte(e.frequency), byte(e.amplitude), byte(e.start)];
  }
}

/** Builds the full 48-byte USB output report (byte 0 = report ID 0x02). PROVISIONAL layout; see constants.ts. */
export function buildOutputReport(o: OutputOptions): Uint8Array {
  const b = new Uint8Array(USB_OUTPUT.length);
  b[0] = USB_OUTPUT.reportId;
  b[USB_OUTPUT.validFlag0] = OUTPUT_FLAGS.flag0CompatibleVibration | OUTPUT_FLAGS.flag0HapticsSelect;
  b[USB_OUTPUT.motorRight] = byte(o.rumbleRight);
  b[USB_OUTPUT.motorLeft] = byte(o.rumbleLeft);

  if (o.micLed) {
    b[USB_OUTPUT.validFlag1]! |= OUTPUT_FLAGS.flag1MicLed;
    b[USB_OUTPUT.micLed] = MIC_LED_REPORT_VALUE[o.micLed];
  }

  if (o.rightTrigger) {
    b[USB_OUTPUT.validFlag0]! |= OUTPUT_FLAGS.flag0RightTrigger;
    b.set(encodeTrigger(o.rightTrigger), USB_OUTPUT.rightTrigger);
  }

  if (o.leftTrigger) {
    b[USB_OUTPUT.validFlag0]! |= OUTPUT_FLAGS.flag0LeftTrigger;
    b.set(encodeTrigger(o.leftTrigger), USB_OUTPUT.leftTrigger);
  }

  if (o.lightbar) {
    b[USB_OUTPUT.validFlag1]! |= OUTPUT_FLAGS.flag1Lightbar;
    b[USB_OUTPUT.validFlag2]! |= OUTPUT_FLAGS.flag2LightbarSetup;
    b[USB_OUTPUT.lightbarSetup] = 0x02;
    b[USB_OUTPUT.lightbarR] = byte(o.lightbar.r); b[USB_OUTPUT.lightbarG] = byte(o.lightbar.g); b[USB_OUTPUT.lightbarB] = byte(o.lightbar.b);
  }

  if (o.audio) encodeAudio(b, o.audio);

  if (o.playerLeds !== null) {
    b[USB_OUTPUT.validFlag1]! |= OUTPUT_FLAGS.flag1PlayerLeds;
    b[USB_OUTPUT.playerLeds] = o.playerLeds & 0x1f;
  }

  return b;
}

function encodeAudio(b: Uint8Array, audio: AudioOutput): void {
  b[USB_OUTPUT.validFlag0]! |= OUTPUT_FLAGS.flag0AudioControl | OUTPUT_FLAGS.flag0SpeakerVolume;
  b[USB_OUTPUT.audioControl] = audio.route === 'speaker' ? AUDIO.pathSpeaker : AUDIO.pathHeadphones;
  b[USB_OUTPUT.speakerVolume] = byte(audio.speakerVolume);
  b[USB_OUTPUT.validFlag1]! |= OUTPUT_FLAGS.flag1AudioControl2;
  // ToInt32, like the C++ core's js_to_int32, so NaN and infinities become 0.
  b[USB_OUTPUT.audioControl2] = (audio.preampGain | 0) & AUDIO.preampMask;

  if (audio.micVolume !== null) {
    b[USB_OUTPUT.validFlag0]! |= OUTPUT_FLAGS.flag0MicVolume;
    b[USB_OUTPUT.micVolume] = Math.min(byte(audio.micVolume), AUDIO.micVolumeMax);
  }
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error('Invalid hex string in capture');
  const out = new Uint8Array(hex.length / 2);

  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);

  return out;
}
