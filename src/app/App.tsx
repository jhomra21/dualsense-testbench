import { createMemo, createSignal, flush, onCleanup, Show } from 'solid-js';
import { Effect, Schema } from 'effect';
import type { AudioResult } from '../audio/analysis';
import { generateSweepInput, GENERATED_VARIANTS } from '../audio/analysis';
import { detectAudioSupport, findControllerDevice, listAudioDevices, requestMicrophoneAccess, type DeviceLists } from '../audio/devices';
import { evaluateButtons } from '../diagnostics/diagnostics';
import { FakeTransport, parseCapture, type CaptureFile } from '../io/capture';
import { Session } from '../io/session';
import type { Transport } from '../io/transport';
import { requestDualSense, webHidAvailable, WebHidTransport } from '../io/webhid';
import { BridgeTransport, connectBridge } from '../io/bridge';
import { decodeFirmware } from '../protocol/firmware';
import { protocolCoreStatus, type ProtocolCoreStatus } from '../protocol/core';
import { analyzeSweepPreferCore, buildOutputPreferCore } from '../runtime/engine';
import { toHex, type AudioOutput, type OutputOptions, type MicLed, type TriggerEffect } from '../protocol/output';
import { AUDIO, BUTTON_IDS, type ButtonId } from '../protocol/constants';
import { download } from './download';
import { AudioIO, HidTransport, ProtocolCore, ReportExport, TestRun } from '../runtime/services';
import { AudioBench } from './AudioBench';
import { CapturePanel, OutputPanel, PageFooter, PageHeader, SessionOverview, type MappingAction, type SessionViewData } from './Views';
import { Stage, type Part } from './Stage';

const audioSupport = detectAudioSupport();

type ToneKind = 'generated' | 'device';

type TriggerMode = TriggerEffect['mode'];

const COLOR_PRESETS = ['#2aa8ff', '#ff4f72', '#79e68a', '#a978ff'] as const;
const nextColor = (current: string) => COLOR_PRESETS[(COLOR_PRESETS.findIndex((color) => color === current) + 1) % COLOR_PRESETS.length] ?? COLOR_PRESETS[0];

const MAPPING_ACTIONS: readonly MappingAction[] = ['none', 'next-color', 'rumble', 'mic', 'players', 'trigger', 'marker'];

const StoredMappings = Schema.Record(Schema.String, Schema.String);

function readMappings(): Partial<Record<ButtonId, MappingAction>> {
  const result: Partial<Record<ButtonId, MappingAction>> = {};

  try {
    const stored = Schema.decodeUnknownSync(StoredMappings)(JSON.parse(localStorage.getItem('dualsense-button-mappings') ?? '{}'));

    for (const id of BUTTON_IDS) {
      const action = MAPPING_ACTIONS.find((candidate) => candidate === stored[id]);

      if (action && action !== 'none') result[id] = action;
    }
  } catch { /* A corrupt stored value means no saved mappings. */ }

  return result;
}

export function App() {
  const session = new Session();
  const [revision, setRevision] = createSignal(0);
  const [diagnosticsRevision, setDiagnosticsRevision] = createSignal(0);
  const [status, setStatus] = createSignal('Ready. Connect a USB controller or replay a synthetic capture.');
  const [audio, setAudio] = createSignal<AudioResult | null>(null);
  const [toneKind, setToneKind] = createSignal<ToneKind>('generated');
  const [variant, setVariant] = createSignal<keyof typeof GENERATED_VARIANTS>('healthy');
  const [audioMessage, setAudioMessage] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [devices, setDevices] = createSignal<Awaited<ReturnType<typeof listAudioDevices>> | null>(null);
  const [inputId, setInputId] = createSignal('');
  const [outputId, setOutputId] = createSignal('');
  const [lightbar, setLightbar] = createSignal('#2aa8ff');
  const [rumbleLeft, setRumbleLeft] = createSignal(0);
  const [rumbleRight, setRumbleRight] = createSignal(0);
  const [micLed, setMicLed] = createSignal<MicLed>('off');
  const [playerLeds, setPlayerLeds] = createSignal(4);
  const [leftMode, setLeftMode] = createSignal<TriggerMode>('off');
  const [rightMode, setRightMode] = createSignal<TriggerMode>('continuous');
  const [triggerForce, setTriggerForce] = createSignal(200);
  const [audioOut, setAudioOut] = createSignal<AudioOutput | null>(null);
  const [mappings, setMappings] = createSignal<Partial<Record<ButtonId, MappingAction>>>(readMappings());
  const [part, setPart] = createSignal<Part>('lightbar');
  const [markerMessage, setMarkerMessage] = createSignal('');
  const [transport, setTransport] = createSignal<Transport | null>(null);
  const [coreStatus, setCoreStatus] = createSignal<ProtocolCoreStatus>(protocolCoreStatus());

  void Effect.runPromise(ProtocolCore.use((service) => service.initialize).pipe(Effect.provide(ProtocolCore.live)))
    .then((core) => setCoreStatus(core));

  let uiFrame: number | undefined;
  let uiFallback: number | undefined;
  let diagnosticsTimer: number | undefined;
  let uiFlushPending = false;

  function flushUiRevision() {
    if (!uiFlushPending) return;

    uiFlushPending = false;

    if (uiFrame !== undefined) window.cancelAnimationFrame(uiFrame);
    window.clearTimeout(uiFallback);
    uiFrame = undefined;
    uiFallback = undefined;
    setRevision((value) => value + 1);
  }

  function scheduleUiRevision() {
    if (uiFlushPending) return;

    uiFlushPending = true;
    uiFrame = window.requestAnimationFrame(flushUiRevision);
    uiFallback = window.setTimeout(flushUiRevision, 50);
  }

  function refreshDiagnostics() {
    window.clearTimeout(diagnosticsTimer);
    diagnosticsTimer = undefined;
    setDiagnosticsRevision((value) => value + 1);
  }

  function scheduleDiagnostics() {
    if (diagnosticsTimer !== undefined) return;

    diagnosticsTimer = window.setTimeout(refreshDiagnostics, 250);
  }

  function computeDiagnostics() {
    return Effect.runSync(TestRun.use((service) => service.diagnostics({
      reports: session.reports,
      frames: session.frames,
      rejected: session.rejected,
      outputs: session.outputs,
      buttonsStartMs: session.buttonsStartMs,
    })).pipe(Effect.provide(TestRun.layer)));
  }

  const diagnostics = createMemo(() => {
    diagnosticsRevision();

    return computeDiagnostics();
  });

  const meta = createMemo(() => { revision();

 return session.meta; });

  const rejectedCount = createMemo(() => { revision();

 return session.rejected.length; });

  const latestOutput = createMemo(() => { revision();

 return session.outputs.at(-1); });

  const buttonsStarted = createMemo(() => { revision();

 return session.buttonsStartMs !== null; });

  const capturedFrameCount = createMemo(() => { revision();

 return session.frames.length; });

  const connected = createMemo(() => ['webhid', 'bridge'].includes(transport()?.kind ?? ''));
  const failures = createMemo(() => diagnostics().checks.filter((check) => check.status === 'fail').length);
  const warnings = createMemo(() => diagnostics().checks.filter((check) => check.status === 'warn').length);

  const last = createMemo(() => { revision();

 return session.latest; });

  const hz = createMemo(() => {
    revision();
    const data = session.reports;
    const first = data[0];
    const final = data.at(-1);

    return first && final && final.t > first.t ? Math.round(((data.length - 1) / (final.t - first.t)) * 1000) : null;
  });

  const buttonSteps = createMemo(() => {
    diagnosticsRevision();

    return session.buttonsStartMs === null ? [] : evaluateButtons(session.reports, session.buttonsStartMs);
  });

  const viewData = createMemo<SessionViewData>(() => ({
    diagnostics: diagnostics(),
    meta: meta(),
    latest: last(),
    hz: hz(),
    rejectedCount: rejectedCount(),
    rejectedMessage: session.rejected[0]?.message,
    buttonsStarted: buttonsStarted(),
    buttonSteps: buttonSteps(),
  }));

  const stopSession = session.subscribe((kind) => {
    if (kind === 'report') {
      scheduleUiRevision();
      scheduleDiagnostics();
    } else {
      setRevision((value) => value + 1);
      refreshDiagnostics();
    }
  });

  onCleanup(() => {
    stopSession();
    window.clearTimeout(diagnosticsTimer);
    flushUiRevision();
    void transport()?.stop();
  });

  async function attach(next: Transport, name: string, synthetic: boolean, buttonsStartMs: number | null, source: 'webhid' | 'bridge' | 'fixture') {
    const previous = transport();

    if (previous && ['webhid', 'bridge'].includes(previous.kind)) await sendOutput(buildOutputPreferCore({ ...options(), rumbleLeft: 0, rumbleRight: 0 }));
    await previous?.stop().catch(() => undefined);
    setTransport(next);
    session.reset({ source, synthetic, name, device: next.device }, buttonsStartMs);
    await Effect.runPromise(HidTransport.use((service) => service.start((report) => session.ingest(report))).pipe(Effect.provide(HidTransport.layer(next))));

    if (next instanceof BridgeTransport) next.onClose = () => {
      if (transport() === next) setStatus('The local helper disconnected.');
    };

    setRevision((value) => value + 1);
  }

  async function connect() {
    const wantsBridge = new URLSearchParams(window.location.search).has('bridge');

    try {
      if (!webHidAvailable() || wantsBridge) {
        const next = await connectBridge();
        setAudio(null);
        await attach(next, next.device.productName, false, null, 'bridge');
        setStatus(`Connected through the local helper: ${next.device.model} · ${next.device.productName}.`);
        void Effect.runPromise(HidTransport.use((service) => service.firmware).pipe(Effect.provide(HidTransport.layer(next)))).then(
          (raw) => session.setFirmware(raw ? decodeFirmware(raw) : null, raw ? null : 'unsupported'),
          (error) => session.setFirmware(null, error instanceof Error ? error.message : String(error)),
        );

        return;
      }

      const device = await requestDualSense();

      if (!device) { setStatus('No controller selected.');

 return; }

      const next = new WebHidTransport(device);
      setAudio(null);
      await attach(next, device.productName, false, null, 'webhid');
      setStatus(`Connected: ${next.device.model} · ${next.device.productName}. Bluetooth reports are flagged; use USB.`);
      void Effect.runPromise(HidTransport.use((service) => service.firmware).pipe(Effect.provide(HidTransport.layer(next)))).then(
        (raw) => session.setFirmware(raw ? decodeFirmware(raw) : null, raw ? null : 'unsupported'),
        (error) => session.setFirmware(null, error instanceof Error ? error.message : String(error)),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setStatus(!webHidAvailable() || wantsBridge
        ? `This browser has no WebHID, so it needs the local helper. On Windows run build\\ninja\\dualsense-cli.exe bridge, then click Connect again. Chrome, Edge and other Chromium browsers connect directly. (${detail})`
        : detail || 'WebHID request failed.');
    }
  }

  async function replay(capture: CaptureFile) {
    setAudio(null);
    await attach(new FakeTransport(capture), capture.name, capture.synthetic, capture.phases.buttonsStartMs, 'fixture');
    setStatus(`Replayed ${capture.name}${capture.synthetic ? ' (synthetic, no hardware involved)' : ''} · ${capture.reports.length} timestamped reports`);
  }

  async function replayFixture(name: string) {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}fixtures/${name}.json`);

      if (!response.ok) throw new Error(`Fixture failed to load (${response.status}).`);
      await replay(parseCapture(await response.text()));
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  async function importCapture(file?: File) {
    if (!file) return;

    try { await replay(parseCapture(await file.text())); }
    catch (error) { setStatus(`Import failed: ${error instanceof Error ? error.message : String(error)}`); }
  }

  function options(): OutputOptions {
    const color = lightbar();

    return {
      rumbleLeft: rumbleLeft(),
      rumbleRight: rumbleRight(),
      lightbar: { r: Number.parseInt(color.slice(1, 3), 16), g: Number.parseInt(color.slice(3, 5), 16), b: Number.parseInt(color.slice(5, 7), 16) },
      playerLeds: playerLeds(),
      micLed: micLed(),
      leftTrigger: { mode: leftMode(), start: 80, end: 160, force: triggerForce(), frequency: 80, amplitude: triggerForce() },
      rightTrigger: { mode: rightMode(), start: 80, end: 160, force: triggerForce(), frequency: 80, amplitude: triggerForce() },
      audio: audioOut(),
    };
  }

  async function sendOutput(bytes: Uint8Array) {
    const current = transport();

    if (!current || !['webhid', 'bridge'].includes(current.kind)) return;

    try {
      await Effect.runPromise(HidTransport.use((service) => service.send(bytes)).pipe(Effect.provide(HidTransport.layer(current))));
      session.recordOutput({ at: performance.now(), transport: current.kind === 'bridge' ? 'win32-hid' : 'webhid', hex: toHex(bytes), result: 'accepted' });
    } catch (error) {
      session.recordOutput({ at: performance.now(), transport: current.kind === 'bridge' ? 'win32-hid' : 'webhid', hex: toHex(bytes), result: 'rejected', error: error instanceof Error ? error.message : String(error) });
    }
  }

  let writing = false;
  let queued: Uint8Array | null = null;

  async function drainOutput() {
    writing = true;

    while (queued) {
      const bytes = queued;
      queued = null;
      await sendOutput(bytes);
    }

    writing = false;
  }

  // Latest report wins: while one write is in flight, newer reports replace the queued one, so dragging a slider never builds a backlog.
  function scheduleOutput(bytes: Uint8Array) {
    queued = bytes;

    if (!writing) void drainOutput();
  }

  // Solid 2 batches signal writes; flush() commits them so options() reads the values just set.
  function update(apply: () => void) {
    apply();
    flush();
    scheduleOutput(buildOutputPreferCore(options()));
  }

  const setColor = (color: string) => update(() => setLightbar(color));
  const togglePlayer = (index: number) => update(() => setPlayerLeds((value) => value ^ (1 << index)));
  const toggleMic = () => update(() => setMicLed((value) => (value === 'off' ? 'on' : 'off')));
  const nextPlayers = () => update(() => setPlayerLeds((value) => (value === 31 ? 1 : ((value << 1) & 31) || 1)));
  const toggleRightTrigger = () => update(() => setRightMode((value) => (value === 'off' ? 'continuous' : 'off')));
  let pulseTimer: number | undefined;

  function pulseRumble() {
    window.clearTimeout(pulseTimer);
    update(() => { setRumbleLeft(200); setRumbleRight(150); });
    pulseTimer = window.setTimeout(() => update(() => { setRumbleLeft(0); setRumbleRight(0); }), 300);
  }

  function saveMappings(next: Partial<Record<ButtonId, MappingAction>>) {
    setMappings(next);
    localStorage.setItem('dualsense-button-mappings', JSON.stringify(next));
  }

  const MAPPING_RUNNERS: Record<Exclude<MappingAction, 'none'>, (id: ButtonId) => void> = {
    'next-color': () => setColor(nextColor(lightbar())),
    rumble: pulseRumble,
    mic: toggleMic,
    players: nextPlayers,
    trigger: toggleRightTrigger,
    marker: (id) => { session.addMarker(id); setMarkerMessage(`Capture marker added for ${id}.`); },
  };

  // Press edges are read from the session, not from reactive state: signal updates are batched, so a short press could fall between two flushes.
  let seenReports = 0;
  let previousButtons: (typeof session.reports)[number]['buttons'] | undefined;

  function applyMappingEdges(current: (typeof session.reports)[number]['buttons']) {
    for (const id of BUTTON_IDS) {
      const action = mappings()[id];

      if (current[id] && !previousButtons?.[id] && action && action !== 'none') MAPPING_RUNNERS[action](id);
    }

    previousButtons = current;
  }

  function runMappings(kind?: 'report' | 'change', incoming?: (typeof session.reports)[number]) {
    const reports = session.reports;

    if (reports.length < seenReports) {
      seenReports = 0;
      previousButtons = undefined;
    }

    for (let index = seenReports; index < reports.length; index++) applyMappingEdges(reports[index]!.buttons);

    seenReports = reports.length;

    if (kind === 'report' && session.truncated && incoming && incoming !== reports.at(-1)) applyMappingEdges(incoming.buttons);
  }

  const stopMappings = session.subscribe(runMappings);

  onCleanup(stopMappings);

  function selectMapping(id: ButtonId, action: MappingAction) {
    const next = { ...mappings() };

    if (action === 'none') delete next[id];
    else next[id] = action;

    saveMappings(next);
  }

  const zeroRumble = () => {
    const current = transport();

    if (current && ['webhid', 'bridge'].includes(current.kind)) void sendOutput(buildOutputPreferCore({ ...options(), rumbleLeft: 0, rumbleRight: 0 }));
  };

  const hiddenRumble = () => { if (document.visibilityState === 'hidden') zeroRumble(); };

  window.addEventListener('pagehide', zeroRumble);
  document.addEventListener('visibilitychange', hiddenRumble);

  onCleanup(() => {
    window.clearTimeout(pulseTimer);
    window.removeEventListener('pagehide', zeroRumble);
    document.removeEventListener('visibilitychange', hiddenRumble);
    zeroRumble();
    void transport()?.stop();
  });

  // A device sweep must not depend on remembering manual setup: it picks the controller's own speaker and microphone when
  // Windows lists them, and routes the controller's audio to its built-in speaker with full mic gain before playing.
  async function prepareControllerAudio(): Promise<string> {
    const lists = devices();

    if (lists && !outputId()) setOutputId(findControllerDevice(lists.outputs));

    if (lists && !inputId()) setInputId(findControllerDevice(lists.inputs));

    if (!connected()) return 'No controller connected, so its speaker routing was not set.';

    setAudioOut({ route: 'speaker', speakerVolume: AUDIO.speakerVolumeMax, preampGain: 2, micVolume: AUDIO.micVolumeMax });
    flush();
    await sendOutput(buildOutputPreferCore(options()));
    const sent = session.outputs.at(-1);

    if (sent?.result !== 'accepted') throw new Error(`The controller rejected the speaker routing command (${sent?.error ?? 'no write recorded'}).`);

    return 'Routed the controller to its speaker (volume 0x64, preamp 2, mic gain 0x40).';
  }

  async function runSweep() {
    setBusy(true);
    setAudioMessage('');

    try {
      if (toneKind() === 'generated') {
        const sampleRate = 48_000;
        setAudio(analyzeSweepPreferCore(generateSweepInput(variant(), sampleRate), sampleRate, 'generated'));
        setAudioMessage('Analyzed generated samples. No audio hardware was involved.');
      } else {
        const routing = await prepareControllerAudio();
        const recording = await Effect.runPromise(AudioIO.use((service) => service.loopback(inputId(), outputId())).pipe(Effect.provide(AudioIO.live)));
        setAudio(await Effect.runPromise(AudioIO.use((service) => service.analyze(recording)).pipe(Effect.provide(AudioIO.live))));
        setAudioMessage(`${routing} Recorded ${recording.inputLabel || 'default microphone'} while playing to ${recording.outputRouting}.`);
      }
    } catch (error) {
      setAudio(null);
      setAudioMessage(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  // Preselect the controller's own speaker and microphone the first time their labels become visible.
  function applyDevices(lists: DeviceLists) {
    setDevices(lists);

    if (!inputId()) setInputId(findControllerDevice(lists.inputs));

    if (!outputId()) setOutputId(findControllerDevice(lists.outputs));
  }

  async function refreshDevices() {
    try { applyDevices(await listAudioDevices()); }
    catch (error) { setAudioMessage(error instanceof Error ? error.message : String(error)); }
  }

  async function grantMic() {
    setAudioMessage('');

    try {
      await requestMicrophoneAccess();
      applyDevices(await listAudioDevices());
      setAudioMessage('Microphone access granted. Device list refreshed.');
    } catch (error: unknown) {
      setAudioMessage(error instanceof Error ? error.message : String(error));
    }
  }

  if (audioSupport.enumerateDevices) void refreshDevices();

  function exportReport(kind: 'json' | 'html' | 'capture') {
    const data = computeDiagnostics();
    const layer = ReportExport.layer;

    if (kind === 'json') void Effect.runPromise(ReportExport.use((service) => service.json(session, data, audio(), navigator.userAgent)).pipe(Effect.provide(layer))).then((text) => download('dualsense-report.json', text, 'application/json'));

    if (kind === 'html') void Effect.runPromise(ReportExport.use((service) => service.html(session, data, audio(), navigator.userAgent)).pipe(Effect.provide(layer))).then((text) => download('dualsense-report.html', text, 'text/html'));

    if (kind === 'capture') void Effect.runPromise(ReportExport.use((service) => service.capture(session)).pipe(Effect.provide(layer))).then((capture) => download('dualsense-capture.json', JSON.stringify(capture), 'application/json'));
  }

  return <main class="page">
    <PageHeader coreStatus={coreStatus} status={status} live={() => last() !== undefined} onConnect={() => void connect()}/>
    <Stage latest={last} hz={hz} lightbar={lightbar} playerLeds={playerLeds} micLed={micLed} rumbleLeft={rumbleLeft} rumbleRight={rumbleRight} leftMode={leftMode} rightMode={rightMode} triggerForce={triggerForce} audio={audioOut} mappings={mappings} part={part} connected={connected} status={status}
      onPart={setPart} onColor={setColor} onPlayer={togglePlayer} onMic={(value) => update(() => setMicLed(value))} onRumble={(left, right) => update(() => { setRumbleLeft(left); setRumbleRight(right); })} onPulse={pulseRumble}
      onTrigger={(side, mode) => update(() => (side === 'l2' ? setLeftMode(mode) : setRightMode(mode)))} onForce={(value) => update(() => setTriggerForce(value))} onAudio={(value) => update(() => setAudioOut(value))} onMapping={selectMapping} onResetMappings={() => saveMappings({})} onConnect={() => void connect()}/>
    <SessionOverview data={viewData} failures={failures} warnings={warnings} onBeginButtons={() => session.markButtonsStart()}/>
    <AudioBench result={audio} source={toneKind} setSource={setToneKind} variant={variant} setVariant={setVariant} devices={devices} inputId={inputId} setInputId={setInputId} outputId={outputId} setOutputId={setOutputId} busy={busy} message={audioMessage} support={audioSupport} onRun={() => void runSweep()} onGrantMic={() => void grantMic()}/>
    <section class="sheet lower">
      <OutputPanel connected={connected} latest={latestOutput} options={options} onSend={(bytes) => scheduleOutput(bytes)}/>
      <CapturePanel frameCount={capturedFrameCount} onReplayFixture={(name) => void replayFixture(name)} onImport={(file) => void importCapture(file)} onExport={exportReport}/>
    </section>
    <Show when={markerMessage()}><p class="toast" role="status">{markerMessage()}</p></Show>
    <PageFooter/>
  </main>;
}
