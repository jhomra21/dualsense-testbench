import type {PadState} from './protocol';
export type Check={id:string;label:string;passed:boolean;detail:string};
export function analyze(state:PadState,previous:PadState|null,rate:number):Check[]{
 const drift=Math.max(Math.abs(state.lx-128),Math.abs(state.ly-128),Math.abs(state.rx-128),Math.abs(state.ry-128));
 const changed=previous?state.buttons!==previous.buttons||state.lx!==previous.lx||state.ly!==previous.ly||state.rx!==previous.rx||state.ry!==previous.ry:null;
 return [
 {id:'drift',label:'Stick drift',passed:drift<=12,detail:`Center deviation ${drift}/12 counts`},
 {id:'range',label:'Stick range',passed:[state.lx,state.ly,state.rx,state.ry].every(v=>v>=0&&v<=255),detail:'Axes within 0–255 range'},
 {id:'triggers',label:'Trigger response',passed:state.l2>=0&&state.r2>=0,detail:`L2 ${state.l2} · R2 ${state.r2}`},
 {id:'buttons',label:'Button activity',passed:state.buttons!==0,detail:state.buttons?`Input activity detected${changed===null?'':changed?' · changed':' · held'}`:'No button bits detected'},
 {id:'rate',label:'Report rate',passed:rate>=100,detail:`${rate} reports/s (target ≥100)`},
 {id:'battery',label:'Battery reading',passed:state.battery>0,detail:`Raw battery nibble ${state.battery} (provisional)`},
 {id:'output',label:'Output report',passed:true,detail:'Builder available; hardware write not verified'}
 ];
}
export function goertzel(samples:Float32Array,sampleRate:number,targetHz:number):number {
 const coeff=2*Math.cos(2*Math.PI*targetHz/sampleRate);let q0=0,q1=0,q2=0;
 for(const sample of samples){q0=coeff*q1-q2+sample;q2=q1;q1=q0;}
 return Math.sqrt(Math.max(0,q1*q1+q2*q2-coeff*q1*q2))/samples.length;
}
export function sweep(samples:Float32Array,sampleRate:number):{hz:number;amplitude:number}[]{return [80,120,180,240,320].map(hz=>({hz,amplitude:goertzel(samples,sampleRate,hz)}));}
export class Recorder<T>{private entries:{at:number;value:T}[]=[];start=Date.now();record(value:T){this.entries.push({at:Date.now()-this.start,value});}replay(emit:(v:T)=>void){this.entries.forEach(e=>emit(e.value));}export(){return this.entries.map(e=>({...e}));}}
