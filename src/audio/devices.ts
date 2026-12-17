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
