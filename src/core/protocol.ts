/** Provisional USB report map. Sony's public HID report protocol is not a complete
 * specification; offsets and output formats here are hypotheses until captured on hardware. */
export const REPORT = { inputId: 0x01, inputLength: 64, buttons: 9, leftX: 1, leftY: 2, rightX: 3, rightY: 4, triggers: 5, l2: 5, r2: 6, battery: 54, outputId: 0x02, outputLength: 48 } as const;
export type PadState = { buttons: number; lx:number; ly:number; rx:number; ry:number; l2:number; r2:number; battery:number };
export function parseUsbReport(data: Uint8Array): PadState {
  if (data.length !== REPORT.inputLength || data[0] !== REPORT.inputId) throw new Error(`Unsupported HID report (${data.length} bytes, id ${data[0] ?? 'none'}). Connect with USB cable, not Bluetooth.`);
  return { buttons:data[REPORT.buttons]!, lx:data[REPORT.leftX]!, ly:data[REPORT.leftY]!, rx:data[REPORT.rightX]!, ry:data[REPORT.rightY]!, l2:data[REPORT.l2]!, r2:data[REPORT.r2]!, battery:data[REPORT.battery]! & 0x0f };
}
export type OutputOptions={player:number; rumble:number; leftTrigger:number; rightTrigger:number};
export function buildOutputReport(o:OutputOptions):Uint8Array {
 const b=new Uint8Array(REPORT.outputLength); b[0]=REPORT.outputId; b[1]=0x03; b[2]=Math.max(0,Math.min(255,o.rumble)); b[3]=Math.max(0,Math.min(4,o.player));
 // Adaptive-trigger bytes are experimental and intentionally isolated pending hardware verification.
 b[10]=Math.max(0,Math.min(255,o.leftTrigger)); b[11]=Math.max(0,Math.min(255,o.rightTrigger)); return b;
}
export function fixture(kind:'healthy'|'drift'|'dropped'|'dead-button'):Uint8Array {
 const b=new Uint8Array(REPORT.inputLength); b[0]=REPORT.inputId;b[REPORT.leftX]=kind==='drift'?190:128;b[REPORT.leftY]=128;b[REPORT.rightX]=128;b[REPORT.rightY]=128;b[REPORT.l2]=30;b[REPORT.r2]=50;b[REPORT.battery]=8;
 b[REPORT.buttons]=kind==='dead-button'?0:0x01; return b;
}
