import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { analyze, Recorder, sweep } from './core/diagnostics';
import { buildOutputReport, fixture, parseUsbReport, type PadState } from './core/protocol';
import './style.css';

type Result = { state: PadState; checks: ReturnType<typeof analyze>; mode: string };
const labels = ['healthy', 'drift', 'dropped', 'dead-button'] as const;
function App() {
  const [result,setResult]=useState<Result|null>(null);
  const [mode,setMode]=useState<string>('Ready');
  const [recording,setRecording]=useState(false);
  const recorder=useMemo(()=>new Recorder<Uint8Array>(),[]);
  const [audio,setAudio]=useState<{hz:number;amplitude:number}[]>([]);
  const run=(kind:typeof labels[number])=>{
    const bytes=fixture(kind);
    try {
      const state=parseUsbReport(bytes);
      const checks=analyze(state,null,kind==='dropped'?24:250);
      if(recording)recorder.record(bytes);
      setResult({state,checks,mode:`Synthetic · ${kind}`});
      setMode(`Fixture loaded: ${kind}`);
    } catch(e) { setMode(e instanceof Error?e.message:'Unable to parse report'); }
  };
  const connect=async()=>{
    if(!('hid' in navigator)){setMode('WebHID unavailable. Use Chrome or Edge on HTTPS or localhost.');return;}
    try {
      // DualSense USB vendor/product IDs. USB only; protocol signatures still require validation.
      const devices=await navigator.hid.requestDevice({filters:[{vendorId:0x054c,productId:0x0ce6}]});
      const device=devices[0]; if(!device){setMode('No device selected.');return;}
      await device.open();setMode(`Connected: ${device.productName||'DualSense'} · waiting for USB reports`);
      device.addEventListener('inputreport',event=>{
        try{
          const input=event as HIDInputReportEvent;
          if(input.reportId!==0x01||input.data.byteLength+1!==64)throw new Error('Unsupported HID report. Connect with USB cable, not Bluetooth.');
          const bytes=new Uint8Array(64);bytes[0]=input.reportId;bytes.set(new Uint8Array(input.data.buffer,input.data.byteOffset,input.data.byteLength),1);
          const state=parseUsbReport(bytes);setResult({state,checks:analyze(state,null,250),mode:'Live USB'});
        }
        catch(e){setMode(e instanceof Error?e.message:'Unsupported report');}
      });
    } catch(e){setMode(e instanceof Error?e.message:'WebHID request failed');}
  };
  useEffect(()=>{if(recording)recorder.start=Date.now();},[recording,recorder]);
  const exportReport=()=>{
    const report={product:'DualSense Test Bench',generatedAt:new Date().toISOString(),transport:result?.mode??'none',protocol:'PROVISIONAL — verify offsets and output bytes against captured USB hardware',checks:result?.checks??[],state:result?.state??null,outputReport:Array.from(buildOutputReport({player:1,rumble:96,leftTrigger:0,rightTrigger:0}))};
    const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='dualsense-test-report.json';a.click();URL.revokeObjectURL(url);
  };
  const exportHtml=()=>{
    const checks=result?.checks??[];
    const html=`<!doctype html><meta charset="utf-8"><title>DualSense Test Report</title><style>body{font:16px system-ui;max-width:760px;margin:40px auto;color:#15221b}h1{color:#08794e}.row{padding:12px;border-bottom:1px solid #ddd}.fail{color:#ae342c}.pass{color:#08794e}</style><h1>DualSense Test Bench</h1><p>${result?.mode??'No fixture run'}</p><p><strong>Protocol offsets are provisional and require hardware validation.</strong></p>${checks.map(c=>`<div class="row ${c.passed?'pass':'fail'}">${c.passed?'PASS':'FAIL'} · ${c.label} — ${c.detail}</div>`).join('')}`;
    const url=URL.createObjectURL(new Blob([html],{type:'text/html'}));const a=document.createElement('a');a.href=url;a.download='dualsense-test-report.html';a.click();URL.revokeObjectURL(url);
  };
  const createSweep=()=>{
    const rate=8000;const samples=new Float32Array(rate);
    for(let i=0;i<samples.length;i++)samples[i]=0.45*Math.sin(2*Math.PI*180*i/rate);
    setAudio(sweep(samples,rate));
  };
  const failures=result?.checks.filter(c=>!c.passed).length??0;
  return <main className="shell">
    <header className="top"><a className="brand" href="#"><span className="brand-mark">D</span><span>DUALSENSE<span className="muted"> / LAB</span></span></a><span className="protocol-tag"><i/> USB PROTOCOL · PROVISIONAL</span></header>
    <section className="hero"><div><p className="eyebrow">HARDWARE DIAGNOSTICS · BUILD 0.1</p><h1>Know what your<br/><em>controller</em> is doing.</h1><p className="intro">Inspect inputs, check response, and export a diagnostic record. Start with synthetic signals, or connect a DualSense over USB.</p><div className="actions"><button className="primary" onClick={()=>void connect()}>Connect controller <span>↗</span></button><span className="hint">Chrome / Edge · USB cable</span></div></div>
      <div className="device-card" aria-label="Controller connection status"><div className="device-orbit orbit-one"/><div className="device-orbit orbit-two"/><div className="device"><div className="dpad"><b/><b/><b/><b/></div><div className="touchpad"><span>DUALSENSE</span></div><div className="sticks"><i/><i/></div><div className="face"><b>△</b><b>○</b><b>×</b><b>□</b></div><div className="lights"><i/><i/><i/></div></div><div className="connection"><span className={result?'live':''}/>{mode}</div></div>
    </section>
    <section className="workspace">
      <div className="section-head"><div><p className="eyebrow">01 / INPUT ANALYSIS</p><h2>Test bench</h2></div><div className={`overall ${result?(failures?'bad':'good'):''}`}><span className="status-dot"/>{result?(failures?`${failures} CHECK${failures===1?'':'S'} NEED ATTENTION`:'ALL CHECKS PASS'):'AWAITING INPUT'}</div></div>
      <div className="bench-grid">
        <article className="panel controls"><div className="panel-title"><h3>Input stream</h3><span className="tiny-label">{result?.mode??'NO DATA'}</span></div><div className="stick-row"><Stick title="LEFT STICK" x={result?.state.lx??128} y={result?.state.ly??128}/><Stick title="RIGHT STICK" x={result?.state.rx??128} y={result?.state.ry??128}/></div>
          <div className="trigger-line"><span>L2 <b>{result?.state.l2??'—'}</b></span><div><i style={{width:`${(result?.state.l2??0)/2.55}%`}}/></div><span>R2 <b>{result?.state.r2??'—'}</b></span></div>
          <div className="fixture-area"><div className="panel-title"><h3>Run a fixture</h3><span className="tiny-label">NO HARDWARE NEEDED</span></div><div className="fixture-buttons">{labels.map(k=><button key={k} className="fixture" onClick={()=>run(k)} data-testid={`fixture-${k}`}>{k.replace('-',' ')}</button>)}</div></div>
        </article>
        <article className="panel checks"><div className="panel-title"><h3>Checks</h3><span className="tiny-label">{result?`${result.checks.length} TESTS`:'7 TESTS'}</span></div>{(result?.checks??['drift','range','triggers','buttons','rate','battery','output'].map((id,i)=>({id,label:['Stick drift','Stick range','Trigger response','Button activity','Report rate','Battery reading','Output report'][i]!,passed:null as unknown as boolean,detail:'Waiting for input'}))).map(c=><div className="check-row" key={c.id}><span className={`check-icon ${c.passed===true?'pass':c.passed===false?'fail':''}`}>{c.passed===true?'✓':c.passed===false?'!':'·'}</span><span className="check-name">{c.label}<small>{c.detail}</small></span><span className={`check-state ${c.passed===true?'pass-text':c.passed===false?'fail-text':''}`}>{c.passed===true?'PASS':c.passed===false?'FAIL':'READY'}</span></div>)}</article>
      </div>
    </section>
    <section className="lower-grid">
      <article className="panel"><div className="panel-title"><div><p className="eyebrow">02 / HAPTICS & SOUND</p><h3>Audio loopback</h3></div><button className="secondary" onClick={createSweep}>Run sweep</button></div><p className="body-copy">A local Goertzel sweep validates the signal-analysis path with generated samples. This is not a microphone recording or measured controller output.</p><div className="sweep">{audio.length?audio.map(a=><div className="tone" key={a.hz}><div className="tone-bar"><i style={{height:`${Math.max(3,a.amplitude*1000)}%`}}/></div><span>{a.hz} Hz</span></div>):<span className="empty-note">Run a generated tone sweep to inspect detector response.</span>}</div></article>
      <article className="panel"><div className="panel-title"><div><p className="eyebrow">03 / CAPTURE & EXPORT</p><h3>Session tools</h3></div><span className="record-label"><i className={recording?'recording':''}/>{recording?'RECORDING':'IDLE'}</span></div><p className="body-copy">Record fixture reports in memory, replay through the same parser, then export a portable result.</p><div className="tool-actions"><button className="secondary" onClick={()=>setRecording(!recording)}>{recording?'Stop recording':'Start recording'}</button><button className="secondary" onClick={()=>recorder.replay(bytes=>{try{const state=parseUsbReport(bytes);setResult({state,checks:analyze(state,null,250),mode:'Replay'});}catch{setMode('Replay report rejected');}})}>Replay capture ({recorder.export().length})</button></div><div className="export-actions"><button onClick={exportReport} className="export">Export JSON</button><button onClick={exportHtml} className="export">Standalone HTML</button></div></article>
    </section>
    <footer><span>DualSense Test Bench <b>·</b> Local-first diagnostics</span><span>HID byte offsets, battery encoding, and output reports are provisional; confirm against real USB captures.</span></footer>
  </main>;
}
function Stick({title,x,y}:{title:string;x:number;y:number}){return <div className="stick"><span>{title}</span><div className="stick-plot"><i/><b style={{left:`${x/255*100}%`,top:`${y/255*100}%`}}/></div><small>X {x} <span>Y {y}</span></small></div>}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
