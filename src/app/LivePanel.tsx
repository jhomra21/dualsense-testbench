import { BUTTON_IDS, BUTTON_LABELS } from '../protocol/constants';
import type { ParsedReport } from '../protocol/types';

function Stick({ title, x, y }: { title: string; x: number; y: number }) {
  return <div className="stick"><span>{title}</span><div className="stick-plot"><b style={{ left: `${(x / 255) * 100}%`, top: `${(y / 255) * 100}%` }} /></div><small>X {x} <span>Y {y}</span></small></div>;
}

export function LivePanel({ last, hz }: { last: ParsedReport | undefined; hz: number | null }) {
  const r = last;
  return <article className="panel" data-testid="live-panel">
    <div className="panel-title"><h3>Live input</h3><span className="tiny-label" data-testid="live-meta">{r ? `SEQ ${r.seq} · ${hz ?? '—'} Hz` : 'NO DATA'}</span></div>
    <div className="stick-row"><Stick title="LEFT STICK" x={r?.lx ?? 128} y={r?.ly ?? 128} /><Stick title="RIGHT STICK" x={r?.rx ?? 128} y={r?.ry ?? 128} /></div>
    <div className="trigger-line"><span>L2 <b data-testid="l2-value">{r?.l2 ?? '—'}</b></span><div><i style={{ width: `${(r?.l2 ?? 0) / 2.55}%` }} /></div><span>R2 <b data-testid="r2-value">{r?.r2 ?? '—'}</b></span></div>
    <div className="chip-grid" aria-label="Pressed buttons">{BUTTON_IDS.map((id) => <span key={id} className={`chip ${r?.buttons[id] ? 'on' : ''}`} data-testid={`btn-${id}`} data-pressed={r?.buttons[id] ? 'true' : 'false'}>{BUTTON_LABELS[id]}</span>)}</div>
    <dl className="readouts">
      <div><dt>D-pad</dt><dd>{r?.dpad ?? '—'}</dd></div>
      <div><dt>Gyro x/y/z</dt><dd data-testid="gyro">{r ? `${r.gyro.x} / ${r.gyro.y} / ${r.gyro.z}` : '—'}</dd></div>
      <div><dt>Accel x/y/z</dt><dd data-testid="accel">{r ? `${r.accel.x} / ${r.accel.y} / ${r.accel.z}` : '—'}</dd></div>
      <div><dt>Touch 1</dt><dd data-testid="touch1">{r ? (r.touch[0].active ? `id ${r.touch[0].id} @ ${r.touch[0].x},${r.touch[0].y}` : 'none') : '—'}</dd></div>
      <div><dt>Touch 2</dt><dd>{r ? (r.touch[1].active ? `id ${r.touch[1].id} @ ${r.touch[1].x},${r.touch[1].y}` : 'none') : '—'}</dd></div>
      <div><dt>Battery</dt><dd data-testid="battery">{r ? (r.battery.percent === null ? r.battery.state : `${r.battery.percent}% ${r.battery.state}`) : '—'}</dd></div>
    </dl>
  </article>;
}
