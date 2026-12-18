import { createMemo, createSignal, onCleanup } from 'solid-js';
import { Effect } from 'effect';
import type { AudioResult } from '../audio/analysis';
import { generateSweepInput, GENERATED_VARIANTS } from '../audio/analysis';
import { detectAudioSupport, listAudioDevices, requestMicrophoneAccess } from '../audio/devices';
import { evaluateButtons } from '../diagnostics/diagnostics';
import { FakeTransport, parseCapture, type CaptureFile } from '../io/capture';
import { Session } from '../io/session';
import type { Transport } from '../io/transport';
import { requestDualSense, webHidAvailable, WebHidTransport } from '../io/webhid';
import { decodeFirmware } from '../protocol/firmware';
import { protocolCoreStatus, type ProtocolCoreStatus } from '../protocol/core';
import { analyzeSweepPreferCore } from '../runtime/engine';
import { toHex, type OutputOptions, type MicLed, type TriggerEffect } from '../protocol/output';
import { download } from './download';
import { AudioIO, HidTransport, ProtocolCore, ReportExport, TestRun } from '../runtime/services';
import { AudioPanel, CapturePanel, Hero, OutputPanel, PageFooter, PageHeader, SessionOverview, type SessionViewData } from './Views';

const audioSupport = detectAudioSupport();

type ToneKind = 'generated' | 'device';

type TriggerMode = TriggerEffect['mode'];

export function App() {
  const session = new Session();
  const [revision, setRevision] = createSignal(0);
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
  const [transport, setTransport] = createSignal<Transport | null>(null);
  const [coreStatus, setCoreStatus] = createSignal<ProtocolCoreStatus>(protocolCoreStatus());

  void Effect.runPromise(ProtocolCore.use((service) => service.initialize).pipe(Effect.provide(ProtocolCore.live)))
    .then((core) => setCoreStatus(core));

  const diagnostics = createMemo(() => {
    revision();

    return Effect.runSync(TestRun.use((service) => service.diagnostics({
      reports: session.reports,
      frames: session.frames,
      rejected: session.rejected,
      outputs: session.outputs,
      buttonsStartMs: session.buttonsStartMs,
    })).pipe(Effect.provide(TestRun.layer)));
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

  const connected = createMemo(() => transport()?.kind === 'webhid');
  const failures = createMemo(() => diagnostics().checks.filter((check) => check.status === 'fail').length);
  const warnings = createMemo(() => diagnostics().checks.filter((check) => check.status === 'warn').length);

  const last = createMemo(() => { revision();

 return session.reports.at(-1); });

  const hz = createMemo(() => {
    revision();
    const data = session.reports;
    const first = data[0];
    const final = data.at(-1);

    return first && final && final.t > first.t ? Math.round(((data.length - 1) / (final.t - first.t)) * 1000) : null;
  });

  const buttonSteps = createMemo(() => {
    revision();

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

  const stopSession = session.subscribe(() => setRevision((value) => value + 1));
  onCleanup(() => { stopSession(); void transport()?.stop(); });

  async function attach(next: Transport, name: string, synthetic: boolean, buttonsStartMs: number | null, source: 'webhid' | 'fixture') {
    await transport()?.stop().catch(() => undefined);
    setTransport(next);
    session.reset({ source, synthetic, name, device: next.device }, buttonsStartMs);
    await Effect.runPromise(HidTransport.use((service) => service.start((report) => session.ingest(report))).pipe(Effect.provide(HidTransport.layer(next))));
    setRevision((value) => value + 1);
  }

  async function connect() {
    if (!webHidAvailable()) { setStatus('WebHID unavailable. Use Chrome or Edge over HTTPS or localhost.');

 return; }

    try {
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
    } catch (error) { setStatus(error instanceof Error ? error.message : 'WebHID request failed.'); }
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
      leftTrigger: { mode: leftMode(), start: 80, end: 160, force: 200, frequency: 80, amplitude: 160 },
      rightTrigger: { mode: rightMode(), start: 80, end: 160, force: 200, frequency: 80, amplitude: 160 },
    };
  }

  async function sendOutput(bytes: Uint8Array) {
    const current = transport();

    if (!current || current.kind !== 'webhid') return;

    try {
      await Effect.runPromise(HidTransport.use((service) => service.send(bytes)).pipe(Effect.provide(HidTransport.layer(current))));
      session.recordOutput({ at: performance.now(), transport: 'webhid', hex: toHex(bytes), result: 'accepted' });
    } catch (error) {
      session.recordOutput({ at: performance.now(), transport: 'webhid', hex: toHex(bytes), result: 'rejected', error: error instanceof Error ? error.message : String(error) });
    }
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
        const recording = await Effect.runPromise(AudioIO.use((service) => service.loopback(inputId(), outputId())).pipe(Effect.provide(AudioIO.live)));
        setAudio(await Effect.runPromise(AudioIO.use((service) => service.analyze(recording)).pipe(Effect.provide(AudioIO.live))));
        setAudioMessage(`Recorded ${recording.inputLabel || 'default microphone'} while playing to ${recording.outputRouting}.`);
      }
    } catch (error) {
      setAudio(null);
      setAudioMessage(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function refreshDevices() {
    try { setDevices(await listAudioDevices()); }
    catch (error) { setAudioMessage(error instanceof Error ? error.message : String(error)); }
  }

  async function grantMic() {
    setAudioMessage('');

    try {
      await requestMicrophoneAccess();
      setDevices(await listAudioDevices());
      setAudioMessage('Microphone access granted. Device list refreshed.');
    } catch (error: unknown) {
      setAudioMessage(error instanceof Error ? error.message : String(error));
    }
  }

  if (audioSupport.enumerateDevices) void refreshDevices();

  function exportReport(kind: 'json' | 'html' | 'capture') {
    const data = diagnostics();
    const layer = ReportExport.layer;

    if (kind === 'json') void Effect.runPromise(ReportExport.use((service) => service.json(session, data, audio(), navigator.userAgent)).pipe(Effect.provide(layer))).then((text) => download('dualsense-report.json', text, 'application/json'));

    if (kind === 'html') void Effect.runPromise(ReportExport.use((service) => service.html(session, data, audio(), navigator.userAgent)).pipe(Effect.provide(layer))).then((text) => download('dualsense-report.html', text, 'text/html'));

    if (kind === 'capture') void Effect.runPromise(ReportExport.use((service) => service.capture(session)).pipe(Effect.provide(layer))).then((capture) => download('dualsense-capture.json', JSON.stringify(capture), 'application/json'));
  }

  return <main class="shell">
    <PageHeader coreStatus={coreStatus}/>
    <Hero status={status} hasReport={() => last() !== undefined} onConnect={() => void connect()}/>
    <SessionOverview data={viewData} failures={failures} warnings={warnings} onBeginButtons={() => session.markButtonsStart()}/>
    <section class="lower-grid">
      <OutputPanel connected={connected} latest={latestOutput} options={options} lightbar={lightbar} setLightbar={setLightbar} setRumbleLeft={setRumbleLeft} setRumbleRight={setRumbleRight} micLed={micLed} setMicLed={setMicLed} playerLeds={playerLeds} setPlayerLeds={setPlayerLeds} leftMode={leftMode} setLeftMode={setLeftMode} rightMode={rightMode} setRightMode={setRightMode} onSend={(bytes) => void sendOutput(bytes)}/>
      <AudioPanel result={audio} source={toneKind} setSource={setToneKind} variant={variant} setVariant={setVariant} devices={devices} inputId={inputId} setInputId={setInputId} outputId={outputId} setOutputId={setOutputId} busy={busy} message={audioMessage} support={audioSupport} onRun={() => void runSweep()} onGrantMic={() => void grantMic()}/>
      <CapturePanel frameCount={capturedFrameCount} onReplayFixture={(name) => void replayFixture(name)} onImport={(file) => void importCapture(file)} onExport={exportReport}/>
    </section>
    <PageFooter/>
  </main>;
}
