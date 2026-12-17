import { useState } from 'react';
import type { OutputAttempt } from '../diagnostics/diagnostics';
import { buildOutputReport, IDLE_OUTPUT, toHex, type MicLed, type OutputOptions, type TriggerEffect } from '../protocol/output';

type Mode = TriggerEffect['mode'];
interface TriggerForm { mode: Mode; a: number; b: number; c: number }
const effect = (f: TriggerForm): TriggerEffect => {
  switch (f.mode) {
    case 'off': return { mode: 'off' };
    case 'continuous': return { mode: 'continuous', start: f.a, force: f.b };
    case 'section': return { mode: 'section', start: f.a, end: f.b, force: f.c };
    case 'vibration': return { mode: 'vibration', frequency: f.a, amplitude: f.b, start: f.c };
  }
};
const PARAMS: Record<Mode, string[]> = { off: [], continuous: ['start', 'force'], section: ['start', 'end', 'force'], vibration: ['frequency', 'amplitude', 'start'] };

function TriggerControls({ title, form, set, id }: { title: string; form: TriggerForm; set: (f: TriggerForm) => void; id: string }) {
  const keys = ['a', 'b', 'c'] as const;
  return <div className="field-group"><label>{title}
    <select value={form.mode} data-testid={`${id}-mode`} onChange={(e) => set({ ...form, mode: e.target.value as Mode })}>{(Object.keys(PARAMS) as Mode[]).map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
    {PARAMS[form.mode].map((name, i) => <label key={name}>{name}<input type="number" min={0} max={255} value={form[keys[i]!]} data-testid={`${id}-${name}`} onChange={(e) => set({ ...form, [keys[i]!]: Number(e.target.value) })} /></label>)}</div>;
}

export function OutputPanel({ canSend, transportLabel, outputs, onSend }: { canSend: boolean; transportLabel: string; outputs: OutputAttempt[]; onSend: (bytes: Uint8Array) => Promise<void> }) {
  const [rumbleL, setRumbleL] = useState(0);
  const [rumbleR, setRumbleR] = useState(0);
  const [color, setColor] = useState('#2aa8ff');
  const [leds, setLeds] = useState(0b00100);
  const [mic, setMic] = useState<MicLed>('off');
  const [lt, setLt] = useState<TriggerForm>({ mode: 'off', a: 80, b: 160, c: 200 });
  const [rt, setRt] = useState<TriggerForm>({ mode: 'continuous', a: 80, b: 160, c: 200 });
  const options = (): OutputOptions => ({
    rumbleLeft: rumbleL, rumbleRight: rumbleR, lightbar: { r: parseInt(color.slice(1, 3), 16), g: parseInt(color.slice(3, 5), 16), b: parseInt(color.slice(5, 7), 16) },
    playerLeds: leds, micLed: mic, leftTrigger: effect(lt), rightTrigger: effect(rt),
  });
  const preview = toHex(buildOutputReport(options()));
  const last = outputs.at(-1);
  return <article className="panel" data-testid="output-panel">
    <div className="panel-title"><div><p className="eyebrow">02 / OUTPUT COMMANDS</p><h3>Lightbar, rumble, triggers</h3></div><span className="tiny-label">{transportLabel}</span></div>
    <p className="body-copy">Builds the 48-byte USB output report. The layout is provisional. This bench can only tell whether the write was accepted, not whether the controller changed.</p>
    <div className="field-grid">
      <label>Lightbar<input type="color" value={color} data-testid="out-color" onChange={(e) => setColor(e.target.value)} /></label>
      <label>Rumble left<input type="range" min={0} max={255} value={rumbleL} data-testid="out-rumble-left" onChange={(e) => setRumbleL(Number(e.target.value))} /></label>
      <label>Rumble right<input type="range" min={0} max={255} value={rumbleR} onChange={(e) => setRumbleR(Number(e.target.value))} /></label>
      <label>Mic LED<select value={mic} onChange={(e) => setMic(e.target.value as MicLed)}><option value="off">off</option><option value="on">on</option><option value="pulse">pulse</option></select></label>
    </div>
    <div className="led-row" aria-label="Player LEDs">{[0, 1, 2, 3, 4].map((i) => <label key={i}><input type="checkbox" checked={(leds >> i & 1) === 1} onChange={() => setLeds(leds ^ (1 << i))} />LED {i + 1}</label>)}</div>
    <div className="field-grid"><TriggerControls title="Left trigger effect" form={lt} set={setLt} id="lt" /><TriggerControls title="Right trigger effect" form={rt} set={setRt} id="rt" /></div>
    <details><summary>Report bytes (hex)</summary><code className="hex" data-testid="out-hex">{preview}</code></details>
    <div className="tool-actions">
      <button className="secondary" disabled={!canSend} data-testid="send-output" onClick={() => void onSend(buildOutputReport(options()))}>Send output report</button>
      <button className="secondary" disabled={!canSend} data-testid="stop-output" onClick={() => void onSend(buildOutputReport({ ...IDLE_OUTPUT, lightbar: { r: 0, g: 0, b: 0 }, playerLeds: 0, micLed: 'off' }))}>Send all-off</button>
    </div>
    <p className="output-status" data-testid="output-status" data-result={last?.result ?? 'none'}>
      {!last ? (canSend ? 'No command sent yet.' : 'Connect a controller to send commands.') : last.result === 'accepted' ? `Command accepted by ${last.transport} (write resolved). Physical effect NOT verified.` : `Command rejected: ${last.error}`}
    </p>
  </article>;
}
