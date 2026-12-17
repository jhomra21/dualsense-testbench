import { useCallback, useEffect, useState } from 'react';
import { analyzeSweep, generateSweepInput, GENERATED_VARIANTS, AUDIO_THRESHOLDS, type AudioResult, type GeneratedVariant } from '../audio/analysis';
import { detectAudioSupport, listAudioDevices, recordLoopbackSweep, requestMicrophoneAccess, type DeviceLists } from '../audio/devices';

type Source = 'generated' | 'device';
const support = detectAudioSupport();

export function AudioPanel({ result, onResult }: { result: AudioResult | null; onResult: (r: AudioResult | null) => void }) {
  const [source, setSource] = useState<Source>('generated');
  const [variant, setVariant] = useState<GeneratedVariant>('healthy');
  const [devices, setDevices] = useState<DeviceLists | null>(null);
  const [inputId, setInputId] = useState('');
  const [outputId, setOutputId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const refresh = useCallback(async () => {
    try { setDevices(await listAudioDevices()); } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { if (support.enumerateDevices) void refresh(); }, [refresh]);
  const grant = async () => {
    try { await requestMicrophoneAccess(); await refresh(); setMessage('Microphone access granted.'); } catch (e) { setMessage(`Microphone access failed: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const run = async () => {
    setBusy(true); setMessage('');
    try {
      if (source === 'generated') {
        const sampleRate = 48000;
        onResult(analyzeSweep(generateSweepInput(variant, sampleRate), sampleRate, 'generated'));
        setMessage('Analyzed generated samples (no audio hardware involved).');
      } else {
        const rec = await recordLoopbackSweep(inputId, outputId);
        onResult(analyzeSweep(rec.samples, rec.sampleRate, 'device'));
        setMessage(`Recorded ${rec.inputLabel || 'default microphone'} while playing to ${rec.outputRouting}. Only what the microphone heard was measured.`);
      }
    } catch (e) { onResult(null); setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <article className="panel" data-testid="audio-panel">
    <div className="panel-title"><div><p className="eyebrow">03 / SPEAKER & MIC</p><h3>Audio sweep</h3></div><button className="secondary" disabled={busy} data-testid="run-sweep" onClick={() => void run()}>{busy ? 'Running…' : 'Run sweep'}</button></div>
    <p className="body-copy">Plays 250, 500, 1000, 2000 and 4000 Hz and measures level, noise and SNR with a Goertzel detector. Pass: level ≥ {AUDIO_THRESHOLDS.passLevelDbfs} dBFS and SNR ≥ {AUDIO_THRESHOLDS.passSnrDb} dB; warn: ≥ {AUDIO_THRESHOLDS.warnLevelDbfs} dBFS and ≥ {AUDIO_THRESHOLDS.warnSnrDb} dB.</p>
    <div className="field-grid">
      <label>Input source<select value={source} data-testid="audio-source" onChange={(e) => setSource(e.target.value as Source)}><option value="generated">Generated samples (no hardware)</option><option value="device">Browser devices (speaker → mic)</option></select></label>
      {source === 'generated'
        ? <label>Generated scenario<select value={variant} data-testid="audio-variant" onChange={(e) => setVariant(e.target.value as GeneratedVariant)}>{(Object.keys(GENERATED_VARIANTS) as GeneratedVariant[]).map((k) => <option key={k} value={k}>{GENERATED_VARIANTS[k].label}</option>)}</select></label>
        : <>
          <label>Microphone<select value={inputId} data-testid="audio-input" onChange={(e) => setInputId(e.target.value)}><option value="">System default</option>{devices?.inputs.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Input ${d.deviceId.slice(0, 6)}`}</option>)}</select></label>
          <label>Speaker<select value={outputId} disabled={!support.contextSinkId} data-testid="audio-output" onChange={(e) => setOutputId(e.target.value)}><option value="">System default</option>{devices?.outputs.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Output ${d.deviceId.slice(0, 6)}`}</option>)}</select></label>
        </>}
    </div>
    {source === 'device' && <div className="tool-actions"><button className="secondary" onClick={() => void grant()} data-testid="grant-mic">Grant mic access / refresh devices</button></div>}
    <p className="tiny-note" data-testid="audio-support">getUserMedia {support.getUserMedia ? 'yes' : 'no'} · enumerateDevices {support.enumerateDevices ? 'yes' : 'no'} · output routing (setSinkId) {support.contextSinkId ? 'yes' : 'no'} · AudioWorklet {support.audioWorklet ? 'yes' : 'no'}{devices && ` · ${devices.inputs.length} inputs / ${devices.outputs.length} outputs${devices.labelsVisible ? '' : ' (names hidden until mic access)'}`}. Choose the controller's entries by name; the browser cannot match them to the HID device.</p>
    {message && <p className="output-status" data-testid="audio-message">{message}</p>}
    {result && <table className="tone-table" data-testid="audio-results" data-overall={result.overall}>
      <caption>{result.source === 'generated' ? 'Generated samples' : 'Device recording'} · {result.sampleRate} Hz · noise floor {result.noiseFloorDbfs} dBFS · overall {result.overall.toUpperCase()}</caption>
      <thead><tr><th>Hz</th><th>Level dBFS</th><th>Noise dBFS</th><th>SNR dB</th><th>Status</th></tr></thead>
      <tbody>{result.tones.map((t) => <tr key={t.hz} data-testid={`tone-${t.hz}`} data-status={t.status}><td>{t.hz}</td><td>{t.levelDbfs}</td><td>{t.noiseDbfs}</td><td>{t.snrDb}</td><td className={`${t.status}-text`}>{t.status.toUpperCase()}{t.note ? ` · ${t.note}` : ''}</td></tr>)}</tbody>
    </table>}
  </article>;
}
