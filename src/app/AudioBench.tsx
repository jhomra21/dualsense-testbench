import { createSignal, For, onCleanup, Show, type Accessor } from 'solid-js';
import type { AudioResult, GeneratedVariant } from '../audio/analysis';
import { GENERATED_VARIANTS } from '../audio/analysis';
import { MicMonitor, playRecording, playTestTone, type AudioSupport, type DeviceLists, type MicLevel, type ToneChannel } from '../audio/devices';

type ToneKind = 'generated' | 'device';

export interface AudioBenchProps {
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

const TONES = [440, 1000, 2000] as const;

const CHANNELS: readonly ToneChannel[] = ['left', 'right', 'both'];

const RECORD_SECONDS = 3;

const GENERATED_VARIANT_KEYS: GeneratedVariant[] = ['healthy', 'dead-2khz', 'noisy'];

function choose<const Values extends readonly string[]>(value: string, values: Values): Values[number] {
  const result = values.find((candidate) => candidate === value);

  if (!result) throw new Error(`Unexpected option: ${value}`);

  return result;
}

export function AudioBench(props: AudioBenchProps) {
  return <section class="sheet" aria-labelledby="audio-title" data-testid="audio-panel">
    <div class="sheet-head"><h2 id="audio-title">Speaker and microphone</h2><span class="mono quiet" data-testid="audio-support">getUserMedia {props.support.getUserMedia ? 'yes' : 'no'} · setSinkId {props.support.contextSinkId ? 'yes' : 'no'}</span></div>
    <p class="body lead">Windows lists the controller as "Speakers (DualSense Wireless Controller)" and "Headset Microphone (DualSense Wireless Controller)". Pick them below. Speaker routing and volume on the controller itself are under the speaker on the photo.</p>
    <Devices {...props}/>
    <div class="columns three">
      <TonePanel outputId={props.outputId}/>
      <MicPanel inputId={props.inputId} outputId={props.outputId}/>
      <SweepPanel {...props}/>
    </div>
  </section>;
}

// Options carry `selected` themselves: a select's value is applied before its device options exist, so the browser would
// show "System default" while a controller device is the one actually in use.
function Devices(props: AudioBenchProps) {
  return <div class="device-row">
    <label class="field">Speaker<select data-testid="audio-output" value={props.outputId()} onChange={(event) => props.setOutputId(event.currentTarget.value)}><option value="">System default</option><For each={props.devices()?.outputs ?? []}>{(device) => <option value={device.deviceId} selected={device.deviceId === props.outputId()}>{device.label || device.deviceId}</option>}</For></select></label>
    <label class="field">Microphone<select data-testid="audio-input" value={props.inputId()} onChange={(event) => props.setInputId(event.currentTarget.value)}><option value="">System default</option><For each={props.devices()?.inputs ?? []}>{(device) => <option value={device.deviceId} selected={device.deviceId === props.inputId()}>{device.label || device.deviceId}</option>}</For></select></label>
    <button class="button" data-testid="grant-mic" onClick={props.onGrantMic}>Allow microphone and refresh devices</button>
  </div>;
}

function TonePanel(props: { outputId: Accessor<string> }) {
  const [hz, setHz] = createSignal<number>(1000);
  const [channel, setChannel] = createSignal<ToneChannel>('both');
  const [playing, setPlaying] = createSignal(false);
  const [note, setNote] = createSignal('');

  async function play() {
    setPlaying(true);
    setNote('');

    try {
      const routing = await playTestTone(props.outputId(), hz(), channel());
      setNote(`Played ${hz()} Hz on ${channel() === 'both' ? 'both channels' : `the ${channel()} channel`} to the ${routing}.`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setPlaying(false);
    }
  }

  return <article class="block">
    <h3>Test tone</h3>
    <div class="segmented" role="group" aria-label="Tone frequency"><For each={TONES}>{(value) => <button class={hz() === value ? 'on' : ''} aria-pressed={hz() === value ? 'true' : 'false'} data-testid={`freq-${value}`} onClick={() => setHz(value)}>{value} Hz</button>}</For></div>
    <div class="segmented" role="group" aria-label="Tone channel"><For each={CHANNELS}>{(value) => <button class={channel() === value ? 'on' : ''} aria-pressed={channel() === value ? 'true' : 'false'} data-testid={`channel-${value}`} onClick={() => setChannel(value)}>{value}</button>}</For></div>
    <button class="button primary" disabled={playing()} data-testid="play-tone" onClick={() => void play()}>{playing() ? 'Playing' : 'Play 1 s tone'}</button>
    <p class="note" data-testid="test-tone-status">{note() || 'The Linux driver sends only the right channel to the built-in speaker; the headphone jack gets both.'}</p>
  </article>;
}

const METER_FLOOR_DB = -60;

const meterWidth = (db: number) => `${Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100))}%`;

function MicPanel(props: { inputId: Accessor<string>; outputId: Accessor<string> }) {
  const [monitor, setMonitor] = createSignal<MicMonitor | null>(null);
  const [level, setLevel] = createSignal<MicLevel>({ rmsDb: -100, peakDb: -100, heldPeakDb: -100 });
  const [recording, setRecording] = createSignal(false);
  const [clip, setClip] = createSignal<string | null>(null);
  const [note, setNote] = createSignal('');

  async function toggle() {
    const current = monitor();

    if (current) {
      setMonitor(null);
      await current.close();

      return;
    }

    try {
      const next = await MicMonitor.open(props.inputId());
      next.watch(setLevel);
      setMonitor(next);
      setNote(`Listening to ${next.label || 'the default microphone'}.`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  }

  async function record() {
    const current = monitor();

    if (!current) return;

    setRecording(true);

    try {
      const blob = await current.record(RECORD_SECONDS);
      const previous = clip();

      if (previous) URL.revokeObjectURL(previous);
      setClip(URL.createObjectURL(blob));
      setNote(`Recorded ${RECORD_SECONDS} s (${Math.round(blob.size / 1024)} KB).`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setRecording(false);
    }
  }

  async function playback() {
    const url = clip();

    if (!url) return;

    try { await playRecording(url, props.outputId()); }
    catch (error) { setNote(error instanceof Error ? error.message : String(error)); }
  }

  onCleanup(() => {
    void monitor()?.close();
    const url = clip();

    if (url) URL.revokeObjectURL(url);
  });

  return <article class="block">
    <h3>Microphone</h3>
    <div class="meter" role="meter" aria-label="Microphone level" aria-valuemin={METER_FLOOR_DB} aria-valuemax={0} aria-valuenow={Math.round(level().rmsDb)} data-testid="mic-level" data-db={Math.round(level().rmsDb)} data-peak={Math.round(level().heldPeakDb)}>
      <span class="meter-fill" style={{ width: meterWidth(level().rmsDb) }}/>
      <span class="meter-peak" style={{ left: meterWidth(level().heldPeakDb) }}/>
    </div>
    <p class="mono quiet">{monitor() ? `${Math.round(level().rmsDb)} dBFS RMS · peak ${Math.round(level().heldPeakDb)} dBFS` : 'not listening'}</p>
    <div class="row wrap">
      <button class="button primary" data-testid="mic-listen" onClick={() => void toggle()}>{monitor() ? 'Stop listening' : 'Start listening'}</button>
      <button class="button" disabled={!monitor() || recording()} data-testid="mic-record" onClick={() => void record()}>{recording() ? 'Recording' : `Record ${RECORD_SECONDS} s`}</button>
      <button class="button" disabled={!clip()} data-testid="mic-playback" onClick={() => void playback()}>Play recording</button>
    </div>
    <p class="note" data-testid="mic-status">{note() || 'Echo cancellation, noise suppression and auto gain are off, so the meter shows the raw input.'}</p>
  </article>;
}

function SweepPanel(props: AudioBenchProps) {
  return <article class="block">
    <div class="block-head"><h3>Frequency sweep</h3><button class="button" disabled={props.busy()} data-testid="run-sweep" onClick={props.onRun}>{props.busy() ? 'Running' : 'Run sweep'}</button></div>
    <p class="body">Plays 250 Hz to 4 kHz and measures each tone with a Goertzel detector. A device run only shows what the chosen microphone heard.</p>
    <label class="field">Source<select data-testid="audio-source" value={props.source()} onChange={(event) => props.setSource(choose(event.currentTarget.value, ['generated', 'device']))}><option value="generated">Generated samples (no hardware)</option><option value="device">Speaker to microphone</option></select></label>
    <Show when={props.source() === 'generated'}>
      <label class="field">Scenario<select data-testid="audio-variant" value={props.variant()} onChange={(event) => props.setVariant(choose(event.currentTarget.value, GENERATED_VARIANT_KEYS))}><For each={GENERATED_VARIANT_KEYS}>{(key) => <option value={key}>{GENERATED_VARIANTS[key].label}</option>}</For></select></label>
    </Show>
    <Show when={props.message()}><p class="note" data-testid="audio-message">{props.message()}</p></Show>
    <Show when={props.result()}>{(audio) => <AudioResults result={audio()}/>}</Show>
  </article>;
}

function AudioResults(props: { result: AudioResult }) {
  return <table class="table mono" data-testid="audio-results" data-overall={props.result.overall}>
    <caption>{props.result.source === 'generated' ? 'Generated samples' : 'Device recording'} · {props.result.sampleRate} Hz · overall {props.result.overall.toUpperCase()}</caption>
    <thead><tr><th>Hz</th><th>Level dBFS</th><th>Noise dBFS</th><th>SNR dB</th><th>Status</th></tr></thead>
    <tbody><For each={props.result.tones}>{(tone) => <tr data-testid={`tone-${tone.hz}`} data-status={tone.status}><td>{tone.hz}</td><td>{tone.levelDbfs}</td><td>{tone.noiseDbfs}</td><td>{tone.snrDb}</td><td class={tone.status}>{tone.status.toUpperCase()}</td></tr>}</For></tbody>
  </table>;
}
