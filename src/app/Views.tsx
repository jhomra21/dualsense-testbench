import { For, Show, type Accessor } from 'solid-js';
import type { AudioResult } from '../audio/analysis';
import { GENERATED_VARIANTS, type GeneratedVariant } from '../audio/analysis';
import type { AudioSupport, DeviceLists } from '../audio/devices';
import type { Check, DiagnosticsResult, ButtonStep } from '../diagnostics/diagnostics';
import type { SessionMeta } from '../io/session';
import type { ParsedReport } from '../protocol/types';
import type { ProtocolCoreStatus } from '../protocol/core';
import { BUTTON_IDS, BUTTON_LABELS, type ButtonId } from '../protocol/constants';
import { IDLE_OUTPUT, type MicLed, type OutputOptions, type TriggerEffect } from '../protocol/output';
import { toHex } from '../protocol/output';
import { buildOutputPreferCore } from '../runtime/engine';
import type { OutputAttempt } from '../diagnostics/diagnostics';

type TriggerMode = TriggerEffect['mode'];

type ToneKind = 'generated' | 'device';

type TriggerSetter = (next: TriggerMode) => void;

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

export function Hero(props: { status: Accessor<string>; hasReport: Accessor<boolean>; onConnect: () => void }) {
  return <section class="hero">
    <div>
      <p class="eyebrow">DUALSENSE TEST BENCH</p>
      <h1>Controller diagnostics</h1>
      <p class="intro">Connect a USB DualSense to inspect reports and run checks.</p>
      <div class="actions"><button class="primary" data-testid="connect" onClick={props.onConnect}>Connect controller</button><span class="hint">Chrome / Edge · USB cable</span></div>
    </div>
    <div class="device-card">
      <div class="device"><div class="touchpad">DUALSENSE</div><div class="sticks"><i/><i/></div><div class="face">△　○<br/>×　□</div></div>
      <div class="connection" data-testid="status"><span class={props.hasReport() ? 'live' : ''}/>{props.status()}</div>
    </div>
  </section>;
}

export function SessionOverview(props: {
  data: Accessor<SessionViewData>;
  failures: Accessor<number>;
  warnings: Accessor<number>;
  onBeginButtons: () => void;
}) {
  return <section class="workspace">
    <div class="section-head">
      <div><p class="eyebrow">01 / INPUT & DIAGNOSTICS</p><h2>Test bench</h2></div>
      <Overall diagnostics={props.data().diagnostics} failures={props.failures()} warnings={props.warnings()}/>
    </div>
    <SessionSummary data={props.data}/>
    <Show when={props.data().rejectedMessage}>{(message) => <div class="alert" role="alert" data-testid="signature-alert">{message()}</div>}</Show>
    <div class="bench-grid">
      <div class="stack">
        <LiveInput data={props.data}/>
        <ButtonPrompt data={props.data} onBegin={props.onBeginButtons}/>
      </div>
      <DiagnosticsPanel diagnostics={props.data().diagnostics}/>
    </div>
  </section>;
}

function Overall(props: { diagnostics: DiagnosticsResult; failures: number; warnings: number }) {
  const { diagnostics, failures, warnings } = props;
  const label = !diagnostics.reportCount ? 'AWAITING INPUT' : failures ? `${failures} FAIL${warnings ? ` · ${warnings} WARN` : ''}` : warnings ? `NO FAILURES · ${warnings} WARN` : 'ALL CHECKS PASS';
  const tone = !diagnostics.reportCount ? '' : failures ? 'bad' : 'good';

  return <div class={`overall ${tone}`} data-testid="overall" data-overall={diagnostics.overall}><span class="status-dot"/>{label}</div>;
}

function SessionSummary(props: { data: Accessor<SessionViewData> }) {
  const view = () => props.data();
  const device = () => view().meta.device;

  const firmware = () => {
    const current = view().meta;

    if (current.firmware) return `FW ${current.firmware.firmwareVersion} · HW ${current.firmware.hardwareVersion}`;

    return current.firmwareError ? 'firmware unavailable' : 'firmware —';
  };

  return <div class="session-line" data-testid="session-line">
    <span data-testid="report-count">{view().diagnostics.reportCount} reports</span>
    <span>{view().rejectedCount} rejected</span>
    <span data-testid="device-model">{device() ? `${device()!.model} (0x${device()!.productId.toString(16)})` : 'no device'}</span>
    <span data-testid="source-kind">{view().meta.source}{view().meta.synthetic ? ' · synthetic' : ''}</span>
    <span data-testid="firmware">{firmware()}</span>
  </div>;
}

function LiveInput(props: { data: Accessor<SessionViewData> }) {
  const latest = () => props.data().latest;

  return <article class="panel" data-testid="live-panel">
    <LiveInputContent latest={latest} hz={() => props.data().hz}/>
  </article>;
}

function LiveInputContent(props: { latest: Accessor<SessionViewData['latest']>; hz: Accessor<number | null> }) {
  const xy = (left: boolean) => {
    const report = props.latest();

    if (left) return `${report?.lx ?? 128} · ${report?.ly ?? 128}`;

    return `${report?.rx ?? 128} · ${report?.ry ?? 128}`;
  };

  return <>
    <div class="panel-title"><h3>Live input</h3><span class="tiny-label" data-testid="live-meta">{props.latest() ? `SEQ ${props.latest()!.seq} · ${props.hz() ?? '—'} Hz` : 'NO DATA'}</span></div>
    <div class="stick-row"><For each={['LEFT STICK', 'RIGHT STICK']}>{(label, index) => <div class="stick"><span>{label}</span><div class="stick-plot"><b/></div><small>{xy(index() === 0)}</small></div>}</For></div>
    <div class="trigger-line"><span>L2 <b data-testid="l2-value">{props.latest()?.l2 ?? '—'}</b></span><span>R2 <b data-testid="r2-value">{props.latest()?.r2 ?? '—'}</b></span></div>
    <div class="chip-grid"><For each={BUTTON_IDS}>{(id) => <span class={`chip ${props.latest()?.buttons[id] ? 'on' : ''}`} data-testid={`btn-${id}`} data-pressed={props.latest()?.buttons[id] ? 'true' : 'false'}>{BUTTON_LABELS[id]}</span>}</For></div>
    <LiveReadouts latest={props.latest}/>
  </>;
}

function LiveReadouts(props: { latest: Accessor<SessionViewData['latest']> }) {
  return <dl class="readouts">
    <SensorReadout label="Battery" testId="battery" value={props.latest() ? `${props.latest()!.battery.percent}% ${props.latest()!.battery.state}` : '—'}/>
    <SensorReadout label="Gyro x/y/z" testId="gyro" value={props.latest() ? `${props.latest()!.gyro.x} / ${props.latest()!.gyro.y} / ${props.latest()!.gyro.z}` : '—'}/>
    <SensorReadout label="Accelerometer" testId="accel" value={props.latest() ? `${props.latest()!.accel.x} / ${props.latest()!.accel.y} / ${props.latest()!.accel.z}` : '—'}/>
    <SensorReadout label="Touch 1" testId="touch1" value={props.latest()?.touch[0].active ? `id ${props.latest()!.touch[0].id}` : 'none'}/>
  </dl>;
}

function SensorReadout(props: { label: string; testId: string; value: string }) {
  return <div><dt>{props.label}</dt><dd data-testid={props.testId}>{props.value}</dd></div>;
}

function ButtonPrompt(props: { data: Accessor<SessionViewData>; onBegin: () => void }) {
  const view = () => props.data();
  const stepFor = (id: ButtonId) => view().buttonSteps.find((step) => step.id === id);
  const next = () => view().buttonSteps.find((step) => step.status === 'pending');

  const prompt = () => {
    if (!view().buttonsStarted) return 'Rest the sticks, rotate both sticks, press both triggers, then begin prompts.';

    if (next()) return `Press: ${next()!.label}`;

    return 'Sequence complete.';
  };


  return <article class="panel" data-testid="button-prompts">
    <div class="panel-title"><h3>Guided button test</h3><button class="secondary" data-testid="begin-buttons" onClick={props.onBegin}>{view().buttonsStarted ? 'Restart prompts' : 'Begin button prompts'}</button></div>
    <p class="body-copy" data-testid="prompt-current">{prompt()}</p>
    <div class="chip-grid"><For each={BUTTON_IDS}>{(id) => <span class={`chip step-${stepFor(id)?.status ?? 'idle'}`} data-testid={`step-${id}`} data-status={stepFor(id)?.status ?? 'idle'}>{stepFor(id)?.label ?? id}</span>}</For></div>
  </article>;
}

function DiagnosticsPanel(props: { diagnostics: DiagnosticsResult }) {
  return <article class="panel checks" data-testid="checks-panel">
    <div class="panel-title"><h3>Diagnostics</h3><span class="tiny-label">{props.diagnostics.reportCount} REPORTS · {(props.diagnostics.durationMs / 1000).toFixed(1)} s</span></div>
    <For each={props.diagnostics.checks}>{(check) => <CheckRow check={check}/>}</For>
  </article>;
}

function CheckRow(props: { check: Check }) {
  const check = props.check;
  const icon = { pass: '✓', warn: '!', fail: '×' }[check.status];

  return <div class="check-row" data-testid={`check-${check.id}`} data-status={check.status}>
    <span class={`check-icon ${check.status}`}>{icon}</span>
    <span class="check-name">{check.label}<small>{check.summary}</small><details><summary>measured / thresholds</summary><pre>{JSON.stringify({ measured: check.measured, thresholds: check.thresholds, notes: check.notes }, null, 1)}</pre></details></span>
    <span class={`check-state ${check.status}-text`}>{check.status.toUpperCase()}</span>
  </div>;
}

export function OutputPanel(props: {
  connected: Accessor<boolean>;
  latest: Accessor<OutputAttempt | undefined>;
  options: Accessor<OutputOptions>;
  lightbar: Accessor<string>;
  setLightbar: (value: string) => void;
  setRumbleLeft: (value: number) => void;
  setRumbleRight: (value: number) => void;
  micLed: Accessor<MicLed>;
  setMicLed: (value: MicLed) => void;
  playerLeds: Accessor<number>;
  setPlayerLeds: (value: number) => void;
  leftMode: Accessor<TriggerMode>;
  setLeftMode: TriggerSetter;
  rightMode: Accessor<TriggerMode>;
  setRightMode: TriggerSetter;
  onSend: (bytes: Uint8Array) => void;
}) {
  const transportLabel = () => props.connected() ? 'WEBHID' : 'NO DEVICE';
  const last = () => props.latest();

  return <article class="panel" data-testid="output-panel">
    <div class="panel-title"><div><p class="eyebrow">02 / OUTPUT COMMANDS</p><h3>Lightbar, rumble, triggers</h3></div><span class="tiny-label">{transportLabel()}</span></div>
    <p class="body-copy">Builds a 48-byte report. An accepted write does not verify physical effect.</p>
    <div class="field-grid">
      <label>Lightbar<input type="color" data-testid="out-color" value={props.lightbar()} onInput={(event) => props.setLightbar(event.currentTarget.value)}/></label>
      <label>Rumble left<input type="range" min="0" max="255" data-testid="out-rumble-left" onInput={(event) => props.setRumbleLeft(Number(event.currentTarget.value))}/></label>
      <label>Rumble right<input type="range" min="0" max="255" data-testid="out-rumble-right" onInput={(event) => props.setRumbleRight(Number(event.currentTarget.value))}/></label>
      <label>Mic LED<select value={props.micLed()} onChange={(event) => props.setMicLed(enumValue(event.currentTarget.value, ['off', 'on', 'pulse']))}><option>off</option><option>on</option><option>pulse</option></select></label>
    </div>
    <div class="led-row"><For each={[0, 1, 2, 3, 4]}>{(index) => <label><input type="checkbox" checked={(props.playerLeds() & (1 << index)) !== 0} onChange={() => props.setPlayerLeds(props.playerLeds() ^ (1 << index))}/>LED {index + 1}</label>}</For></div>
    <div class="field-grid">
      <TriggerSelector label="Left trigger effect" testId="lt-mode" value={props.leftMode()} onChange={props.setLeftMode}/>
      <TriggerSelector label="Right trigger effect" testId="rt-mode" value={props.rightMode()} onChange={props.setRightMode}/>
    </div>
    <details><summary>Report bytes (hex)</summary><code class="hex" data-testid="out-hex">{toHex(buildOutputPreferCore(props.options()))}</code></details>
    <div class="tool-actions">
      <button class="secondary" disabled={!props.connected()} data-testid="send-output" onClick={() => props.onSend(buildOutputPreferCore(props.options()))}>Send output report</button>
      <button class="secondary" disabled={!props.connected()} data-testid="stop-output" onClick={() => props.onSend(buildOutputPreferCore({ ...IDLE_OUTPUT, lightbar: { r: 0, g: 0, b: 0 }, playerLeds: 0, micLed: 'off' }))}>Send all-off</button>
    </div>
    <p class="output-status" data-testid="output-status" data-result={last()?.result ?? 'none'}>{outputStatus(last(), props.connected())}</p>
  </article>;
}

function TriggerSelector(props: { label: string; testId: string; value: TriggerMode; onChange: TriggerSetter }) {
  return <label>{props.label}<select data-testid={props.testId} value={props.value} onChange={(event) => props.onChange(enumValue(event.currentTarget.value, ['off', 'continuous', 'section', 'vibration']))}><For each={['off', 'continuous', 'section', 'vibration'] as const}>{(mode) => <option value={mode}>{mode}</option>}</For></select></label>;
}

function outputStatus(last: OutputAttempt | undefined, connected: boolean): string {
  if (!last) return connected ? 'No command sent yet.' : 'Connect a controller to send commands.';

  if (last.result === 'accepted') return 'Command accepted by webhid (write resolved). Physical effect NOT verified.';

  return `Command rejected: ${last.error}`;
}

function enumValue<const Values extends readonly string[]>(value: string, values: Values): Values[number] {
  const result = values.find((candidate) => candidate === value);

  if (!result) throw new Error(`Unexpected option: ${value}`);

  return result;
}

interface AudioPanelProps {
  result: Accessor<AudioResult | null>;
  source: Accessor<ToneKind>;
  setSource: (value: ToneKind) => void;
  variant: Accessor<GeneratedVariant>;
  setVariant: (value: GeneratedVariant) => void;
  devices: Accessor<DeviceLists | null>;
  inputId: Accessor<string>;
  setInputId: (value: string) => void;
  outputId: Accessor<string>;
  setOutputId: (value: string) => void;
  busy: Accessor<boolean>;
  message: Accessor<string>;
  support: AudioSupport;
  onRun: () => void;
  onGrantMic: () => void;
}

export function AudioPanel(props: AudioPanelProps) {
  const result = () => props.result();

  return <article class="panel" data-testid="audio-panel">
    <div class="panel-title"><div><p class="eyebrow">03 / SPEAKER & MIC</p><h3>Audio sweep</h3></div><button class="secondary" disabled={props.busy()} data-testid="run-sweep" onClick={props.onRun}>{props.busy() ? 'Running…' : 'Run sweep'}</button></div>
    <p class="body-copy">Measure 250 Hz to 4 kHz with a Goertzel detector. Device recording is only what the selected microphone hears.</p>
    <div class="field-grid">
      <label>Input source<select data-testid="audio-source" value={props.source()} onChange={(event) => props.setSource(enumValue(event.currentTarget.value, ['generated', 'device']))}><option value="generated">Generated samples (no hardware)</option><option value="device">Browser devices (speaker → mic)</option></select></label>
      <Show when={props.source() === 'generated'} fallback={<DeviceSelectors props={props}/>}>
        <label>Generated scenario<select data-testid="audio-variant" value={props.variant()} onChange={(event) => props.setVariant(enumValue(event.currentTarget.value, GENERATED_VARIANT_KEYS))}><For each={GENERATED_VARIANT_KEYS}>{(key) => <option value={key}>{GENERATED_VARIANTS[key].label}</option>}</For></select></label>
      </Show>
    </div>
    <p class="tiny-note" data-testid="audio-support">getUserMedia {props.support.getUserMedia ? 'yes' : 'no'} · enumerateDevices {props.support.enumerateDevices ? 'yes' : 'no'} · setSinkId {props.support.contextSinkId ? 'yes' : 'no'}</p>
    <Show when={props.message()}><p class="output-status" data-testid="audio-message">{props.message()}</p></Show>
    <Show when={result()}>{(audio) => <AudioResults result={audio()}/>}</Show>
  </article>;
}

const GENERATED_VARIANT_KEYS: GeneratedVariant[] = ['healthy', 'dead-2khz', 'noisy'];

function DeviceSelectors(props: { props: AudioPanelProps }) {
  return <>
    <label>Microphone<select data-testid="audio-input" value={props.props.inputId()} onChange={(event) => props.props.setInputId(event.currentTarget.value)}><option value="">System default</option><For each={props.props.devices()?.inputs ?? []}>{(device) => <option value={device.deviceId}>{device.label || device.deviceId}</option>}</For></select></label>
    <label>Speaker<select data-testid="audio-output" value={props.props.outputId()} onChange={(event) => props.props.setOutputId(event.currentTarget.value)}><option value="">System default</option><For each={props.props.devices()?.outputs ?? []}>{(device) => <option value={device.deviceId}>{device.label || device.deviceId}</option>}</For></select></label>
    <button class="secondary" data-testid="grant-mic" onClick={props.props.onGrantMic}>Grant mic access / refresh devices</button>
  </>;
}

function AudioResults(props: { result: AudioResult }) {
  return <table class="tone-table" data-testid="audio-results" data-overall={props.result.overall}>
    <caption>{props.result.source === 'generated' ? 'Generated samples' : 'Device recording'} · {props.result.sampleRate} Hz · overall {props.result.overall.toUpperCase()}</caption>
    <thead><tr><th>Hz</th><th>Level dBFS</th><th>Noise dBFS</th><th>SNR dB</th><th>Status</th></tr></thead>
    <tbody><For each={props.result.tones}>{(tone) => <tr data-testid={`tone-${tone.hz}`} data-status={tone.status}><td>{tone.hz}</td><td>{tone.levelDbfs}</td><td>{tone.noiseDbfs}</td><td>{tone.snrDb}</td><td>{tone.status.toUpperCase()}</td></tr>}</For></tbody>
  </table>;
}

export function CapturePanel(props: {
  frameCount: Accessor<number>;
  onReplayFixture: (name: string) => void;
  onImport: (file?: File) => void;
  onExport: (kind: 'json' | 'html' | 'capture') => void;
}) {
  const fixtures = ['synthetic-healthy', 'synthetic-stick-drift', 'synthetic-dropped-reports', 'synthetic-dead-button'];

  return <article class="panel" data-testid="capture-panel">
    <div class="panel-title"><div><p class="eyebrow">04 / CAPTURE, REPLAY & REPORTS</p><h3>Session tools</h3></div></div>
    <p class="body-copy">Timestamped raw reports replay through the same parser and diagnostics.</p>
    <div class="fixture-buttons"><For each={fixtures}>{(name) => <button class="fixture" data-testid={`replay-${name}`} onClick={() => props.onReplayFixture(name)}>{name.replace('synthetic-', 'synthetic · ').replaceAll('-', ' ')}</button>}</For></div>
    <label class="file-label">Import capture JSON<input type="file" accept="application/json,.json" data-testid="import-capture" onChange={(event) => props.onImport(event.currentTarget.files?.[0])}/></label>
    <div class="export-actions">
      <button class="export" data-testid="export-capture" disabled={props.frameCount() === 0} onClick={() => props.onExport('capture')}>Export capture</button>
      <button class="export" data-testid="export-json" onClick={() => props.onExport('json')}>Export report JSON</button>
      <button class="export" data-testid="export-html" onClick={() => props.onExport('html')}>Export report HTML</button>
    </div>
  </article>;
}

export function PageHeader(props: { coreStatus: Accessor<ProtocolCoreStatus> }) {
  const engine = () => props.coreStatus().engine === 'shared-cpp-wasm' ? `C++ WASM CORE ${props.coreStatus().sha256?.slice(0, 8) ?? ''}` : 'TYPESCRIPT FALLBACK';

  return <header class="top"><a class="brand" href="#"><span class="brand-mark">D</span><span>DUALSENSE<span class="muted"> / LAB</span></span></a><span class="protocol-tag" data-testid="core-engine" data-engine={props.coreStatus().engine} title={props.coreStatus().fallbackReason ?? `sha256 ${props.coreStatus().sha256 ?? ""}`}>USB PROTOCOL · PROVISIONAL · {engine()}</span></header>;
}

export function PageFooter() {
  return <footer><span>DualSense Test Bench · Local-first diagnostics</span><span>Protocol bytes are provisional and not verified against physical hardware.</span></footer>;
}
