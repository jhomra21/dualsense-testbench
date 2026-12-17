import { BUTTON_IDS, type ButtonId } from '../protocol/constants';
import type { Check, DiagnosticsResult, ButtonStep } from '../diagnostics/diagnostics';

const LABEL = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' } as const;
const ICON = { pass: '✓', warn: '!', fail: '×' } as const;

export function ChecksPanel({ diagnostics }: { diagnostics: DiagnosticsResult }) {
  return <article className="panel checks" data-testid="checks-panel">
    <div className="panel-title"><h3>Diagnostics</h3><span className="tiny-label">{diagnostics.reportCount} REPORTS · {(diagnostics.durationMs / 1000).toFixed(1)} s</span></div>
    {diagnostics.checks.map((c: Check) => <div className="check-row" key={c.id} data-testid={`check-${c.id}`} data-status={c.status}>
      <span className={`check-icon ${c.status}`}>{ICON[c.status]}</span>
      <span className="check-name">{c.label}<small>{c.summary}</small>
        <details><summary>measured / thresholds</summary><pre>{JSON.stringify({ measured: c.measured, thresholds: c.thresholds, notes: c.notes }, null, 1)}</pre></details></span>
      <span className={`check-state ${c.status}-text`}>{LABEL[c.status]}</span>
    </div>)}
  </article>;
}

export function ButtonPrompts({ steps, started, onBegin }: { steps: ButtonStep[]; started: boolean; onBegin: () => void }) {
  const next = steps.find((s) => s.status === 'pending');
  const byId = new Map<ButtonId, ButtonStep>(steps.map((s) => [s.id, s]));
  return <div className="prompts" data-testid="button-prompts">
    <div className="panel-title"><h3>Guided button test</h3><button className="secondary" onClick={onBegin} data-testid="begin-buttons">{started ? 'Restart prompts' : 'Begin button prompts'}</button></div>
    <p className="body-copy" data-testid="prompt-current">{!started ? 'Rest the sticks for the first second, rotate both sticks, press both triggers, then begin the prompts. Each control has 2 s.' : next ? `Press: ${next.label}` : steps.some((s) => s.status === 'fail') ? 'Sequence finished with missed controls.' : 'Sequence complete.'}</p>
    <div className="chip-grid">{BUTTON_IDS.map((id) => { const s = byId.get(id); return <span key={id} className={`chip step-${s?.status ?? 'idle'}`} data-testid={`step-${id}`} data-status={s?.status ?? 'idle'}>{s?.label ?? id}</span>; })}</div>
  </div>;
}

export type { DiagnosticsResult };
