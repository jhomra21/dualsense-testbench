import { SWEEP_HZ, SWEEP_PLAN, sweepDurationMs } from './analysis';

export interface AudioSupport { getUserMedia: boolean; enumerateDevices: boolean; audioWorklet: boolean; contextSinkId: boolean; elementSinkId: boolean }

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

export function detectAudioSupport(): AudioSupport {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

  return {
    getUserMedia: !!md?.getUserMedia,
    enumerateDevices: !!md?.enumerateDevices,
    audioWorklet: typeof AudioWorkletNode !== 'undefined',
    contextSinkId: typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype,
    elementSinkId: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
  };
}

export interface DeviceLists { inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[]; labelsVisible: boolean }

export async function listAudioDevices(): Promise<DeviceLists> {
  if (!navigator.mediaDevices?.enumerateDevices) throw new Error('enumerateDevices is unavailable in this browser.');
  const all = await navigator.mediaDevices.enumerateDevices();
  const inputs = all.filter((d) => d.kind === 'audioinput');
  const outputs = all.filter((d) => d.kind === 'audiooutput');

  return { inputs, outputs, labelsVisible: [...inputs, ...outputs].some((d) => d.label !== '') };
}

/** Browsers hide device names until a getUserMedia grant; this asks once and releases the stream. */
export async function requestMicrophoneAccess(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia is unavailable in this browser.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
}

const WORKLET = `class Rec extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('rec',Rec)`;

export interface LoopbackRecording { samples: Float32Array; sampleRate: number; outputRouting: string; inputLabel: string }

/** Plays the sweep through the chosen output while recording the chosen input. Empty ids mean the system default. */
export async function recordLoopbackSweep(inputId: string, outputId: string): Promise<LoopbackRecording> {
  const support = detectAudioSupport();

  if (!support.getUserMedia) throw new Error('getUserMedia is unavailable in this browser.');

  if (!support.audioWorklet) throw new Error('AudioWorklet is unavailable; cannot record samples.');
  const ctx: SinkContext = new AudioContext();
  let stream: MediaStream | null = null;

  try {
    let outputRouting = 'system default output';

    if (outputId) {
      if (!ctx.setSinkId) throw new Error('This browser cannot route Web Audio to a chosen output (setSinkId unsupported). Set the controller as the system default output instead.');
      await ctx.setSinkId(outputId);
      outputRouting = `output device ${outputId}`;
    }

    stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: inputId ? { exact: inputId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    await ctx.resume();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const chunks: Float32Array[] = [];
    const recorder = new AudioWorkletNode(ctx, 'rec');
    recorder.port.onmessage = (e: MessageEvent<Float32Array>) => chunks.push(e.data);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(recorder);
    recorder.connect(mute).connect(ctx.destination);
    const origin = ctx.currentTime + 0.05;
    SWEEP_HZ.forEach((hz, k) => {
      const at = origin + (SWEEP_PLAN.leadMs + k * SWEEP_PLAN.slotMs) / 1000;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = hz;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.25, at + 0.01);
      gain.gain.setValueAtTime(0.25, at + SWEEP_PLAN.toneMs / 1000 - 0.01);
      gain.gain.linearRampToValueAtTime(0, at + SWEEP_PLAN.toneMs / 1000);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + SWEEP_PLAN.toneMs / 1000 + 0.02);
    });
    await new Promise((r) => setTimeout(r, sweepDurationMs() + 150));
    recorder.disconnect();
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const samples = new Float32Array(total);
    let offset = 0;

    for (const c of chunks) { samples.set(c, offset); offset += c.length; }

    return { samples, sampleRate: ctx.sampleRate, outputRouting, inputLabel: stream.getAudioTracks()[0]?.label ?? '' };
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    await ctx.close();
  }
}

export type ToneChannel = 'left' | 'right' | 'both';

/** Picks the first device whose label names the controller, or '' (system default) when none does. */
export function findControllerDevice(devices: readonly MediaDeviceInfo[]): string {
  return devices.find((device) => /dualsense/i.test(device.label))?.deviceId ?? '';
}

async function routedContext(outputId: string): Promise<{ ctx: SinkContext; routing: string }> {
  const ctx: SinkContext = new AudioContext();

  if (!outputId) return { ctx, routing: 'system default output' };

  if (!ctx.setSinkId) {
    await ctx.close();
    throw new Error('This browser cannot route Web Audio to a chosen output (setSinkId unsupported). Set the controller as the system default output instead.');
  }

  await ctx.setSinkId(outputId);

  return { ctx, routing: 'chosen output' };
}

/** Plays a sine tone on one or both channels of the chosen output. Resolves when the tone has finished. */
export async function playTestTone(outputId: string, hz: number, channel: ToneChannel, seconds = 1): Promise<string> {
  const { ctx, routing } = await routedContext(outputId);

  try {
    await ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const merger = ctx.createChannelMerger(2);
    const start = ctx.currentTime + 0.05;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.3, start + 0.02);
    gain.gain.setValueAtTime(0.3, start + seconds - 0.02);
    gain.gain.linearRampToValueAtTime(0, start + seconds);
    osc.connect(gain);

    if (channel !== 'right') gain.connect(merger, 0, 0);

    if (channel !== 'left') gain.connect(merger, 0, 1);
    merger.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + seconds + 0.02);
    await new Promise<void>((resolve) => { osc.onended = () => resolve(); });

    return routing;
  } finally {
    await ctx.close();
  }
}

/** rmsDb and peakDb describe the latest analyser window; heldPeakDb holds the highest peak for about a second, then falls 0.5 dB per frame. */
export interface MicLevel { rmsDb: number; peakDb: number; heldPeakDb: number }

const PEAK_HOLD_FRAMES = 60;

const toDb = (value: number) => (value > 0 ? Math.max(-100, 20 * Math.log10(value)) : -100);

/** Live microphone level and short recordings from one input device. */
export class MicMonitor {
  private constructor(
    private readonly stream: MediaStream,
    private readonly ctx: AudioContext,
    private readonly analyser: AnalyserNode,
    private frame = 0,
  ) {}

  static async open(inputId: string): Promise<MicMonitor> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia is unavailable in this browser.');

    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: inputId ? { exact: inputId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // Chrome only pulls audio through nodes that reach the destination; the zero gain keeps the mic out of the speakers.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(analyser).connect(mute).connect(ctx.destination);
    await ctx.resume();

    return new MicMonitor(stream, ctx, analyser);
  }

  get label(): string {
    return this.stream.getAudioTracks()[0]?.label ?? '';
  }

  /** Calls `onLevel` once per animation frame until `close()`. */
  watch(onLevel: (level: MicLevel) => void): void {
    const buffer = new Float32Array(this.analyser.fftSize);
    let held = -100;
    let holdFrames = 0;

    const tick = () => {
      this.analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      let peak = 0;

      for (const sample of buffer) {
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }

      const peakDb = toDb(peak);

      if (peakDb >= held) { held = peakDb; holdFrames = PEAK_HOLD_FRAMES; }
      else if (holdFrames > 0) holdFrames--;
      else held = Math.max(peakDb, held - 0.5);

      onLevel({ rmsDb: toDb(Math.sqrt(sum / buffer.length)), peakDb, heldPeakDb: held });
      this.frame = requestAnimationFrame(tick);
    };

    this.frame = requestAnimationFrame(tick);
  }

  record(seconds: number): Promise<Blob> {
    const recorder = new MediaRecorder(this.stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);

    const done = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
    });

    recorder.start();
    window.setTimeout(() => recorder.stop(), seconds * 1000);

    return done;
  }

  async close(): Promise<void> {
    cancelAnimationFrame(this.frame);
    this.stream.getTracks().forEach((track) => track.stop());
    await this.ctx.close();
  }
}

type SinkElement = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

/** Plays a recording through the chosen output. Resolves when playback ends. */
export async function playRecording(url: string, outputId: string): Promise<void> {
  const element: SinkElement = new Audio(url);

  if (outputId) {
    if (!element.setSinkId) throw new Error('This browser cannot route playback to a chosen output (setSinkId unsupported).');
    await element.setSinkId(outputId);
  }

  await element.play();
  await new Promise<void>((resolve) => { element.onended = () => resolve(); });
}
