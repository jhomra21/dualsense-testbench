import { For, Show, type Accessor } from 'solid-js';
import type { Check, DiagnosticsResult, ButtonStep, OutputAttempt } from '../diagnostics/diagnostics';
import type { SessionMeta } from '../io/session';
import type { ParsedReport } from '../protocol/types';
import type { ProtocolCoreStatus } from '../protocol/core';
import { BUTTON_IDS, type ButtonId } from '../protocol/constants';
import { IDLE_OUTPUT, toHex, type OutputOptions } from '../protocol/output';
import { buildOutputPreferCore } from '../runtime/engine';

export interface SessionViewData {
  diagnostics: DiagnosticsResult;
  meta: SessionMeta;
  latest: ParsedReport | undefined;
  hz: number | null;
  rejectedCount: number;
  rejectedMessage: string | undefined;
  buttonsStarted: boolean;
  buttonSteps: ButtonStep[];
}

export type MappingAction = 'none' | 'next-color' | 'rumble' | 'mic' | 'players' | 'trigger' | 'marker';

export function PageHeader(props: { coreStatus: Accessor<ProtocolCoreStatus>; status: Accessor<string>; live: Accessor<boolean>; onConnect: () => void }) {
  const engine = () => (props.coreStatus().engine === 'shared-cpp-wasm' ? `C++ WASM CORE ${props.coreStatus().sha256?.slice(0, 8) ?? ''}` : 'TYPESCRIPT FALLBACK');

  return <header class="masthead">
    <div class="title-block">
      <h1>DualSense Test Bench</h1>
      <p class="status" data-testid="status"><span class={`live-dot ${props.live() ? 'live' : ''}`}/>{props.status()}</p>
    </div>
    <div class="masthead-actions">
      <span class="engine mono" data-testid="core-engine" data-engine={props.coreStatus().engine} title={props.coreStatus().fallbackReason ?? `sha256 ${props.coreStatus().sha256 ?? ''}`}>{engine()}</span>
      <button class="button primary" data-testid="connect" onClick={props.onConnect}>Connect controller</button>
    </div>
  </header>;
}

export function SessionOverview(props: {
  data: Accessor<SessionViewData>;
  failures: Accessor<number>;
  warnings: Accessor<number>;
  onBeginButtons: () => void;
}) {
  return <section class="sheet" aria-labelledby="diag-title">
    <div class="sheet-head">
      <h2 id="diag-title">Diagnostics</h2>
      <Overall diagnostics={props.data().diagnostics} failures={props.failures()} warnings={props.warnings()}/>
    </div>
    <SessionSummary data={props.data}/>
    <Show when={props.data().rejectedMessage}>{(message) => <p class="alert" role="alert" data-testid="signature-alert">{message()}</p>}</Show>
    <div class="columns">
      <div class="stack">
        <Sensors data={props.data}/>
        <ButtonPrompt data={props.data} onBegin={props.onBeginButtons}/>
      </div>
      <DiagnosticsPanel diagnostics={props.data().diagnostics}/>
    </div>
  </section>;
}

function Overall(props: { diagnostics: DiagnosticsResult; failures: number; warnings: number }) {
  const label = () => {
    const { diagnostics, failures, warnings } = props;

    if (!diagnostics.reportCount) return 'Awaiting input';

    if (failures) return `${failures} failing${warnings ? `, ${warnings} warning` : ''}`;

    return warnings ? `No failures, ${warnings} warning` : 'All checks pass';
  };

  const tone = () => (!props.diagnostics.reportCount ? '' : props.failures ? 'fail' : 'pass');

  return <p class={`overall ${tone()}`} data-testid="overall" data-overall={props.diagnostics.overall}>{label()}</p>;
}

function SessionSummary(props: { data: Accessor<SessionViewData> }) {
  const view = () => props.data();
  const device = () => view().meta.device;

  const firmware = () => {
    const current = view().meta;

    if (current.firmware) return `FW ${current.firmware.firmwareVersion} · HW ${current.firmware.hardwareVersion}`;

    return current.firmwareError ? 'firmware unavailable' : 'firmware not read';
  };

  return <dl class="facts mono" data-testid="session-line">
    <div><dt>Reports</dt><dd data-testid="report-count">{view().diagnostics.reportCount} reports</dd></div>
    <div><dt>Rejected</dt><dd>{view().rejectedCount}</dd></div>
    <div><dt>Device</dt><dd data-testid="device-model">{device() ? `${device()!.model} (0x${device()!.productId.toString(16)})` : 'none'}</dd></div>
    <div><dt>Source</dt><dd data-testid="source-kind">{view().meta.source}{view().meta.synthetic ? ' · synthetic' : ''}</dd></div>
    <div><dt>Firmware</dt><dd data-testid="firmware">{firmware()}</dd></div>
  </dl>;
}

function Sensors(props: { data: Accessor<SessionViewData> }) {
  const latest = () => props.data().latest;
  const vec = (value: { x: number; y: number; z: number } | undefined) => (value ? `${value.x} / ${value.y} / ${value.z}` : 'none');

  return <article class="block" data-testid="live-panel">
    <h3>Sensors</h3>
    <dl class="readouts mono">
      <div><dt>Battery</dt><dd data-testid="battery">{latest() ? `${latest()!.battery.percent}% ${latest()!.battery.state}` : 'none'}</dd></div>
      <div><dt>Gyro x / y / z</dt><dd data-testid="gyro">{vec(latest()?.gyro)}</dd></div>
      <div><dt>Accel x / y / z</dt><dd data-testid="accel">{vec(latest()?.accel)}</dd></div>
      <div><dt>Report rate</dt><dd>{props.data().hz ? `${props.data().hz} Hz` : 'none'}</dd></div>
    </dl>
  </article>;
}

function ButtonPrompt(props: { data: Accessor<SessionViewData>; onBegin: () => void }) {
  const view = () => props.data();
  const stepFor = (id: ButtonId) => view().buttonSteps.find((step) => step.id === id);
  const next = () => view().buttonSteps.find((step) => step.status === 'pending');

  const prompt = () => {
    if (!view().buttonsStarted) return 'Rest the sticks, rotate both sticks, press both triggers, then begin the prompts.';

    if (next()) return `Press ${next()!.label}`;

    return 'Sequence complete.';
  };

  return <article class="block" data-testid="button-prompts">
    <div class="block-head"><h3>Guided button test</h3><button class="button" data-testid="begin-buttons" onClick={props.onBegin}>{view().buttonsStarted ? 'Restart prompts' : 'Begin prompts'}</button></div>
    <p class="prompt" data-testid="prompt-current">{prompt()}</p>
    <ul class="steps mono"><For each={BUTTON_IDS}>{(id) => <li class={`step ${stepFor(id)?.status ?? 'idle'}`} data-testid={`step-${id}`} data-status={stepFor(id)?.status ?? 'idle'}>{stepFor(id)?.label ?? id}</li>}</For></ul>
  </article>;
}

function DiagnosticsPanel(props: { diagnostics: DiagnosticsResult }) {
  return <article class="block" data-testid="checks-panel">
    <div class="block-head"><h3>Checks</h3><span class="mono quiet">{props.diagnostics.reportCount} reports · {(props.diagnostics.durationMs / 1000).toFixed(1)} s</span></div>
    <ol class="checks"><For each={props.diagnostics.checks}>{(check) => <CheckRow check={check}/>}</For></ol>
  </article>;
}

function CheckRow(props: { check: Check }) {
  return <li class="check" data-testid={`check-${props.check.id}`} data-status={props.check.status}>
    <span class="check-name">{props.check.label}<small>{props.check.summary}</small></span>
    <span class={`check-state mono ${props.check.status}`}>{props.check.status.toUpperCase()}</span>
    <details><summary>Measured values and thresholds</summary><pre>{JSON.stringify({ measured: props.check.measured, thresholds: props.check.thresholds, notes: props.check.notes }, null, 1)}</pre></details>
  </li>;
}

export function OutputPanel(props: { connected: Accessor<boolean>; latest: Accessor<OutputAttempt | undefined>; options: Accessor<OutputOptions>; onSend: (bytes: Uint8Array) => void }) {
  return <article class="block" data-testid="output-panel">
    <div class="block-head"><h3>Output report</h3><span class="mono quiet">{props.connected() ? 'controller connected' : 'no device'}</span></div>
    <p class="body">The 48-byte report built from the controls above. A resolved write means the browser accepted it, not that the controller did anything.</p>
    <code class="hex mono" data-testid="out-hex">{toHex(buildOutputPreferCore(props.options()))}</code>
    <div class="row">
      <button class="button" disabled={!props.connected()} data-testid="send-output" onClick={() => props.onSend(buildOutputPreferCore(props.options()))}>Send report</button>
      <button class="button" disabled={!props.connected()} data-testid="stop-output" onClick={() => props.onSend(buildOutputPreferCore({ ...IDLE_OUTPUT, lightbar: { r: 0, g: 0, b: 0 }, playerLeds: 0, micLed: 'off' }))}>Send all-off</button>
    </div>
    <p class="note" data-testid="output-status" data-result={props.latest()?.result ?? 'none'}>{outputStatus(props.latest(), props.connected())}</p>
  </article>;
}

function outputStatus(last: OutputAttempt | undefined, connected: boolean): string {
  if (!last) return connected ? 'No command sent yet.' : 'Connect a controller to send commands.';

  if (last.result === 'accepted') return 'Command accepted by webhid or the local helper (write resolved). Physical effect NOT verified.';

  return `Command rejected: ${last.error}`;
}

export function CapturePanel(props: {
  frameCount: Accessor<number>;
  onReplayFixture: (name: string) => void;
  onImport: (file?: File) => void;
  onExport: (kind: 'json' | 'html' | 'capture') => void;
}) {
  const fixtures = ['synthetic-healthy', 'synthetic-stick-drift', 'synthetic-dropped-reports', 'synthetic-dead-button'];

  return <article class="block" data-testid="capture-panel">
    <h3>Capture and replay</h3>
    <p class="body">Timestamped raw reports replay through the same parser and checks. The four fixtures are synthetic.</p>
    <div class="row wrap"><For each={fixtures}>{(name) => <button class="button" data-testid={`replay-${name}`} onClick={() => props.onReplayFixture(name)}>{name.replace('synthetic-', '').replaceAll('-', ' ')}</button>}</For></div>
    <label class="field file">Import capture JSON<input type="file" accept="application/json,.json" data-testid="import-capture" onChange={(event) => props.onImport(event.currentTarget.files?.[0])}/></label>
    <div class="row wrap">
      <button class="button" data-testid="export-capture" disabled={props.frameCount() === 0} onClick={() => props.onExport('capture')}>Export capture</button>
      <button class="button" data-testid="export-json" onClick={() => props.onExport('json')}>Export report JSON</button>
      <button class="button" data-testid="export-html" onClick={() => props.onExport('html')}>Export report HTML</button>
    </div>
  </article>;
}

export function PageFooter() {
  return <footer class="colophon">
    <span>DualSense Test Bench. Runs locally in the browser over WebHID or the local helper.</span>
    <span>Input layout, light bar and rumble checked on one USB DualSense. Trigger effects, player LEDs and mic LED are not yet confirmed.</span>
  </footer>;
}
