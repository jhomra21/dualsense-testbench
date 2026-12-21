import { createSignal, For, onCleanup, Show, type Accessor } from 'solid-js';
import { BUTTON_IDS, BUTTON_LABELS, type ButtonId } from '../protocol/constants';
import type { MicLed, TriggerEffect } from '../protocol/output';
import type { Dpad, ParsedReport } from '../protocol/types';
import type { MappingAction } from './Views';

export type Part = ButtonId | 'lightbar' | 'players' | 'mic-led' | 'rumble' | 'speaker';

type TriggerMode = TriggerEffect['mode'];

export interface StageProps {
  latest: Accessor<ParsedReport | undefined>;
  hz: Accessor<number | null>;
  lightbar: Accessor<string>;
  playerLeds: Accessor<number>;
  micLed: Accessor<MicLed>;
  rumbleLeft: Accessor<number>;
  rumbleRight: Accessor<number>;
  leftMode: Accessor<TriggerMode>;
  rightMode: Accessor<TriggerMode>;
  triggerForce: Accessor<number>;
  mappings: Accessor<Partial<Record<ButtonId, MappingAction>>>;
  part: Accessor<Part>;
  connected: Accessor<boolean>;
  status: Accessor<string>;
  onPart: (part: Part) => void;
  onColor: (color: string) => void;
  onPlayer: (index: number) => void;
  onMic: (value: MicLed) => void;
  onRumble: (left: number, right: number) => void;
  onPulse: () => void;
  onTrigger: (side: 'l2' | 'r2', mode: TriggerMode) => void;
  onForce: (value: number) => void;
  onMapping: (id: ButtonId, action: MappingAction) => void;
  onResetMappings: () => void;
  onConnect: () => void;
}

const COLOR_PRESETS = ['#2aa8ff', '#ff4f72', '#79e68a', '#a978ff', '#ffb020', '#ffffff'] as const;

const MAPPING_LABELS: Record<MappingAction, string> = {
  none: 'Nothing',
  'next-color': 'Next light bar color',
  rumble: 'Rumble pulse',
  mic: 'Toggle mic LED',
  players: 'Next player LED pattern',
  trigger: 'Toggle R2 resistance',
  marker: 'Add capture marker',
};

const MAPPING_ORDER: MappingAction[] = ['none', 'next-color', 'rumble', 'mic', 'players', 'trigger', 'marker'];

const OFFSET_X = 200;

const DPAD_ARROW = { up: 'M0 -9 L7 2 H-7 Z', down: 'M0 9 L7 -2 H-7 Z', left: 'M-9 0 L2 -7 V7 Z', right: 'M9 0 L-2 -7 V7 Z' } as const;

const SHELL = 'M500 92 C610 92 690 88 760 104 C830 120 872 150 892 210 C918 290 930 380 918 470 C908 540 860 578 806 570 C760 563 735 530 712 486 C690 444 668 410 630 400 C590 392 545 392 500 392 C455 392 410 392 370 400 C332 410 310 444 288 486 C265 530 240 563 194 570 C140 578 92 540 82 470 C70 380 82 290 108 210 C128 150 170 120 240 104 C310 88 390 92 500 92 Z';

const CORE = 'M326 98 C420 93 580 93 674 98 C694 170 700 236 690 300 C680 362 650 392 600 394 H400 C350 392 320 362 310 300 C300 236 306 170 326 98 Z';

const TOUCHPAD = 'M378 102 C450 98 550 98 622 102 C628 150 628 205 620 246 C560 252 440 252 380 246 C372 205 372 150 378 102 Z';

const LIGHT_LEFT = 'M366 108 C360 160 360 210 370 252';

const LIGHT_RIGHT = 'M634 108 C640 160 640 210 630 252';

function pressed(report: ParsedReport | undefined, id: ButtonId): boolean {
  return report?.buttons[id] ?? false;
}

function stickOffset(value: number | undefined): number {
  return (((value ?? 128) - 128) / 128) * 16;
}

export function Stage(props: StageProps) {
  return <section class="stage" aria-label="Live controller">
    <Figure {...props}/>
    <Inspector {...props}/>
  </section>;
}

const NARROW = '(max-width: 760px)';

function useNarrow() {
  const query = window.matchMedia(NARROW);
  const [narrow, setNarrow] = createSignal(query.matches);
  const update = () => setNarrow(query.matches);

  query.addEventListener('change', update);
  onCleanup(() => query.removeEventListener('change', update));

  return narrow;
}

function Figure(props: StageProps) {
  const report = () => props.latest();
  const narrow = useNarrow();

  return <figure class="figure">
    <svg class="drawing" viewBox={narrow() ? '270 50 860 580' : '0 0 1400 640'} role="img" aria-label="DualSense controller, live state" data-testid="controller-svg">
      <defs>
        <filter id="glow" x="-200%" y="-50%" width="500%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
        <clipPath id="shell-clip"><path d={SHELL}/></clipPath>
      </defs>
      <g transform={`translate(${OFFSET_X} 40)`}>
        <Triggers {...props}/>
        <path class="shell" d={SHELL} data-part="rumble" onClick={() => props.onPart('rumble')}/>
        <g clip-path="url(#shell-clip)"><path class="core" d={CORE}/></g>
        <Shoulders {...props}/>
        <Touchpad {...props}/>
        <Dpad {...props}/>
        <FaceButtons {...props}/>
        <Stick id="l3" cx={380} cy={322} x={report()?.lx} y={report()?.ly} props={props}/>
        <Stick id="r3" cx={620} cy={322} x={report()?.rx} y={report()?.ry} props={props}/>
        <CenterControls {...props}/>
      </g>
      <Show when={!narrow()}><Callouts {...props}/></Show>
    </svg>
    <figcaption class="caption">
      <span>Fig. 1 · DualSense, top view. Original drawing, not Sony artwork.</span>
      <span class="mono" data-testid="live-meta">{report() ? `seq ${report()!.seq} · ${props.hz() ?? '—'} Hz` : 'no report stream'}</span>
    </figcaption>
  </figure>;
}

function Triggers(props: StageProps) {
  const level = (side: 'l2' | 'r2') => (props.latest()?.[side] ?? 0) / 255;

  return <g class="triggers">
    <For each={['l2', 'r2'] as const}>{(side) => {
      const x = side === 'l2' ? 196 : 690;

      return <g class={`trigger ${props.part() === side ? 'selected' : ''}`} role="button" tabindex="0" aria-label={`${side.toUpperCase()} trigger`} onClick={() => props.onPart(side)} onKeyDown={(event) => { if (event.key === 'Enter') props.onPart(side); }}>
        <rect class="trigger-body" x={x} y={22} width={114} height={46} rx={14}/>
        <rect class="trigger-level" data-testid={`visual-${side}-level`} x={x} y={22 + 46 * (1 - level(side))} width={114} height={46 * level(side)} rx={14}/>
      </g>;
    }}</For>
  </g>;
}

function Shoulders(props: StageProps) {
  const shoulder = (id: 'l1' | 'r1', d: string) => <path class={`shoulder ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} d={d} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}/>;

  return <g>
    {shoulder('l1', 'M168 128 C190 100 236 88 300 86 L304 100 C246 104 204 116 180 140 Z')}
    {shoulder('r1', 'M832 128 C810 100 764 88 700 86 L696 100 C754 104 796 116 820 140 Z')}
  </g>;
}

function Touchpad(props: StageProps) {
  const point = (index: 0 | 1) => {
    const touch = props.latest()?.touch[index];

    return touch?.active ? { x: 380 + (touch.x / 1920) * 240, y: 102 + (touch.y / 1080) * 146 } : null;
  };

  const leds = () => [0, 1, 2, 3, 4].map((index) => <rect class={`player-led ${props.playerLeds() & (1 << index) ? 'lit' : ''}`} x={468 + index * 14} y={262} width={8} height={3} rx={1.5} data-testid={`visual-player-${index}`}/>);

  return <g>
    <path class={`touchpad ${pressed(props.latest(), 'touchpad') ? 'on' : ''} ${props.part() === 'touchpad' ? 'selected' : ''}`} d={TOUCHPAD} role="button" tabindex="0" aria-label="Touchpad" data-testid="visual-touchpad" onClick={() => props.onPart('touchpad')}/>
    <g class={`lightbar ${props.part() === 'lightbar' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Light bar color" data-testid="visual-lightbar" onClick={() => props.onPart('lightbar')}>
      <path class="lightbar-glow" d={LIGHT_LEFT} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-glow" d={LIGHT_RIGHT} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-line" d={LIGHT_LEFT} stroke={props.lightbar()}/>
      <path class="lightbar-line" d={LIGHT_RIGHT} stroke={props.lightbar()}/>
    </g>
    <For each={[0, 1] as const}>{(index) => <Show when={point(index)}>{(spot) => <circle class="touch-point" cx={spot().x} cy={spot().y} r={9} data-testid={`visual-touch-${index}`}/>}</Show>}</For>
    <g class={`players ${props.part() === 'players' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Player LEDs" data-testid="visual-player-leds" onClick={() => props.onPart('players')}>
      <rect class="hit" x={458} y={254} width={84} height={18}/>
      {leds()}
    </g>
  </g>;
}

function Dpad(props: StageProps) {
  const arm = (id: 'up' | 'down' | 'left' | 'right', dx: number, dy: number) => <g transform={`translate(${235 + dx} ${232 + dy})`} class={`key ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}>
    <rect x={-17} y={-17} width={34} height={34} rx={6}/>
    <path class="glyph-fill" d={DPAD_ARROW[id]}/>
  </g>;

  return <g>{arm('up', 0, -36)}{arm('down', 0, 36)}{arm('left', -36, 0)}{arm('right', 36, 0)}</g>;
}

function FaceGlyph(props: { id: 'triangle' | 'circle' | 'cross' | 'square' }) {
  if (props.id === 'triangle') return <path class="glyph" d="M0 -9 L8.5 6 H-8.5 Z"/>;

  if (props.id === 'circle') return <circle class="glyph" r={8.5}/>;

  if (props.id === 'cross') return <path class="glyph" d="M-7.5 -7.5 L7.5 7.5 M7.5 -7.5 L-7.5 7.5"/>;

  return <rect class="glyph" x={-7.5} y={-7.5} width={15} height={15}/>;
}

function FaceButtons(props: StageProps) {
  const face = (id: 'triangle' | 'circle' | 'cross' | 'square', dx: number, dy: number) => <g transform={`translate(${765 + dx} ${232 + dy})`} class={`key round ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} data-pressed={pressed(props.latest(), id) ? 'true' : 'false'} onClick={() => props.onPart(id)}>
    <circle r={20}/>
    <FaceGlyph id={id}/>
  </g>;

  return <g>{face('triangle', 0, -40)}{face('circle', 40, 0)}{face('cross', 0, 40)}{face('square', -40, 0)}</g>;
}

function Stick(props: { id: 'l3' | 'r3'; cx: number; cy: number; x: number | undefined; y: number | undefined; props: StageProps }) {
  const on = () => pressed(props.props.latest(), props.id);

  return <g class={`stick ${on() ? 'on' : ''} ${props.props.part() === props.id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[props.id]} data-testid={`visual-${props.id}-stick`} onClick={() => props.props.onPart(props.id)}>
    <circle class="stick-well" cx={props.cx} cy={props.cy} r={50}/>
    <circle class="stick-cap" cx={props.cx + stickOffset(props.x)} cy={props.cy + stickOffset(props.y)} r={33}/>
    <circle class="stick-dimple" cx={props.cx + stickOffset(props.x)} cy={props.cy + stickOffset(props.y)} r={22}/>
  </g>;
}

function CenterControls(props: StageProps) {
  const small = (id: 'create' | 'options', x: number) => <g class={`key pill ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}>
    <rect x={x - 6} y={112} width={12} height={28} rx={6}/>
  </g>;

  const micLit = () => props.micLed() !== 'off';

  return <g>
    {small('create', 346)}{small('options', 654)}
    <g class="speaker" role="button" tabindex="0" aria-label="Speaker" data-testid="visual-speaker" onClick={() => props.onPart('speaker')}>
      <For each={[0, 1, 2, 3, 4, 5, 6]}>{(index) => <circle cx={482 + index * 6} cy={286} r={1.4}/>}</For>
    </g>
    <g class={`key round ps ${pressed(props.latest(), 'ps') ? 'on' : ''} ${props.part() === 'ps' ? 'selected' : ''}`} transform="translate(500 322)" role="button" tabindex="0" aria-label="PS button" data-testid="visual-ps" onClick={() => props.onPart('ps')}>
      <circle r={14}/>
      <text class="ps-text" y={4}>PS</text>
    </g>
    <g class={`key pill ${pressed(props.latest(), 'mute') ? 'on' : ''} ${props.part() === 'mute' || props.part() === 'mic-led' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Mic mute button" data-testid="visual-mute" onClick={() => props.onPart('mic-led')}>
      <rect x={484} y={350} width={32} height={10} rx={5}/>
      <rect class={`mic-led ${micLit() ? 'lit' : ''}`} x={492} y={353.5} width={16} height={3} rx={1.5} data-testid="visual-mic-led"/>
    </g>
  </g>;
}

interface Callout { part: Part; group?: readonly Part[]; side: 'left' | 'right'; y: number; tx: number; ty: number; label: string; value: (report: ParsedReport | undefined, props: StageProps) => string }

const fmt3 = (value: number | undefined) => String(value ?? '—').padStart(3, ' ');

const DPAD_NAMES = { N: 'up', NE: 'up-right', E: 'right', SE: 'down-right', S: 'down', SW: 'down-left', W: 'left', NW: 'up-left', none: 'released' } satisfies Record<Dpad, string>;

const FACE_IDS = ['triangle', 'circle', 'cross', 'square'] as const;

// Rows run top to bottom in the order of their targets so no two leaders cross. Targets are canvas coordinates.
const CALLOUTS: Callout[] = [
  { part: 'l2', side: 'left', y: 70, tx: 453, ty: 85, label: 'L2 trigger', value: (r) => `${fmt3(r?.l2)} / 255` },
  { part: 'l1', side: 'left', y: 130, tx: 436, ty: 140, label: 'L1', value: (r) => (r?.buttons.l1 ? 'pressed' : 'released') },
  { part: 'lightbar', side: 'left', y: 186, tx: 563, ty: 165, label: 'Light bar', value: (_r, p) => p.lightbar().toUpperCase() },
  { part: 'create', side: 'left', y: 242, tx: 540, ty: 172, label: 'Create', value: (r) => (r?.buttons.create ? 'pressed' : 'released') },
  { part: 'up', group: ['up', 'down', 'left', 'right'], side: 'left', y: 298, tx: 382, ty: 272, label: 'Directional buttons', value: (r) => DPAD_NAMES[r?.dpad ?? 'none'] },
  { part: 'l3', side: 'left', y: 354, tx: 530, ty: 362, label: 'Left stick', value: (r) => `x ${fmt3(r?.lx)} · y ${fmt3(r?.ly)}${r?.buttons.l3 ? ' · L3' : ''}` },
  { part: 'rumble', side: 'left', y: 466, tx: 350, ty: 540, label: 'Rumble motors', value: (_r, p) => `L ${fmt3(p.rumbleLeft())} · R ${fmt3(p.rumbleRight())}` },
  { part: 'r2', side: 'right', y: 70, tx: 947, ty: 85, label: 'R2 trigger', value: (r) => `${fmt3(r?.r2)} / 255` },
  { part: 'r1', side: 'right', y: 130, tx: 964, ty: 140, label: 'R1', value: (r) => (r?.buttons.r1 ? 'pressed' : 'released') },
  { part: 'options', side: 'right', y: 186, tx: 860, ty: 166, label: 'Options', value: (r) => (r?.buttons.options ? 'pressed' : 'released') },
  { part: 'touchpad', side: 'right', y: 242, tx: 760, ty: 172, label: 'Touchpad', value: (r) => (r?.touch.filter((t) => t.active).map((t) => `${t.x},${t.y}`).join(' · ') || (r?.buttons.touchpad ? 'clicked' : 'no touch')) },
  { part: 'triangle', group: FACE_IDS, side: 'right', y: 298, tx: 1025, ty: 272, label: 'Action buttons', value: (r) => FACE_IDS.filter((id) => r?.buttons[id]).join(' + ') || 'released' },
  { part: 'players', side: 'right', y: 354, tx: 742, ty: 303, label: 'Player LEDs', value: (_r, p) => litPlayers(p.playerLeds()) },
  { part: 'r3', side: 'right', y: 410, tx: 870, ty: 362, label: 'Right stick', value: (r) => `x ${fmt3(r?.rx)} · y ${fmt3(r?.ry)}${r?.buttons.r3 ? ' · R3' : ''}` },
  { part: 'mic-led', group: ['mic-led', 'mute'], side: 'right', y: 466, tx: 716, ty: 395, label: 'Mic mute and LED', value: (r, p) => `${r?.buttons.mute ? 'pressed' : 'released'} · LED ${p.micLed()}` },
];

function litPlayers(mask: number): string {
  const lit = [1, 2, 3, 4, 5].filter((n) => mask & (1 << (n - 1)));

  return lit.length ? `lit ${lit.join(', ')}` : 'all off';
}

function Callouts(props: StageProps) {
  return <g class="callouts">
    <For each={CALLOUTS}>{(c) => {
      const left = c.side === 'left';
      const x = left ? 24 : 1376;
      const elbow = left ? 236 : 1164;
      const selected = () => (c.group ?? [c.part]).includes(props.part());

      return <g class={`callout ${selected() ? 'selected' : ''}`} role="button" tabindex="0" aria-label={`Select ${c.label}`} data-testid={`callout-${c.part}`} onClick={() => props.onPart(c.part)} onKeyDown={(event) => { if (event.key === 'Enter') props.onPart(c.part); }}>
        <rect class="hit" x={left ? 0 : elbow} y={c.y - 48} width={left ? elbow : 1400 - elbow} height={54}/>
        <path class="leader" d={`M${elbow} ${c.y} L${c.tx} ${c.ty}`}/>
        <circle class="leader-end" cx={c.tx} cy={c.ty} r={2.5}/>
        <line class="rule" x1={x} x2={elbow} y1={c.y} y2={c.y}/>
        <text class="callout-label" x={x} y={c.y - 27} text-anchor={left ? 'start' : 'end'}>{c.label}</text>
        <text class="callout-value" x={x} y={c.y - 8} text-anchor={left ? 'start' : 'end'} data-testid={`value-${c.part}`}>{c.value(props.latest(), props)}</text>
      </g>;
    }}</For>
  </g>;
}

function Inspector(props: StageProps) {
  const part = () => props.part();

  const buttonPart = () => {
    const current = props.part();

    return isButton(current) ? current : undefined;
  };

  return <aside class="inspector" aria-live="polite" data-testid="inspector">
    <div class="inspector-head">
      <h2>{partTitle(part())}</h2>
      <Show when={!props.connected()}><span class="note">Not connected: changes are shown here but nothing is sent.</span></Show>
    </div>
    <Show when={part() === 'lightbar'}><LightbarControls {...props}/></Show>
    <Show when={part() === 'players'}><PlayerControls {...props}/></Show>
    <Show when={part() === 'mic-led' || part() === 'mute'}><MicControls {...props}/></Show>
    <Show when={part() === 'rumble'}><RumbleControls {...props}/></Show>
    <Show when={part() === 'l2' || part() === 'r2'}><TriggerControls {...props}/></Show>
    <Show when={part() === 'speaker'}><p class="note">The controller's speaker and microphone are separate USB audio devices on Windows. Use the Speaker and microphone section below.</p></Show>
    <Show when={buttonPart()}>{(id) => <MappingControls stage={props} id={id()}/>}</Show>
  </aside>;
}

const PART_TITLES: Partial<Record<Part, string>> = { lightbar: 'Light bar', players: 'Player LEDs', 'mic-led': 'Mic mute and LED', rumble: 'Rumble motors', speaker: 'Speaker', l2: 'L2 trigger', r2: 'R2 trigger' };

function partTitle(part: Part): string {
  return PART_TITLES[part] ?? (isButton(part) ? BUTTON_LABELS[part] : part);
}

function isButton(part: Part): part is ButtonId {
  return part in BUTTON_LABELS;
}

function LightbarControls(props: StageProps) {
  return <div class="controls">
    <label class="field">Color <input type="color" data-testid="out-color" value={props.lightbar()} onInput={(event) => props.onColor(event.currentTarget.value)}/><span class="mono">{props.lightbar().toUpperCase()}</span></label>
    <div class="swatches" role="group" aria-label="Preset colors">
      <For each={COLOR_PRESETS}>{(color) => <button class={`swatch ${props.lightbar() === color ? 'current' : ''}`} style={{ 'background-color': color }} aria-label={`Light bar ${color}`} data-testid={`swatch-${color.slice(1)}`} onClick={() => props.onColor(color)}/>}</For>
    </div>
    <p class="note">Sent as you drag. If writes back up, only the newest color is sent. Verified on hardware.</p>
  </div>;
}

function PlayerControls(props: StageProps) {
  return <div class="controls">
    <div class="toggles" role="group" aria-label="Player LEDs">
      <For each={[0, 1, 2, 3, 4]}>{(index) => <button class={`toggle ${props.playerLeds() & (1 << index) ? 'on' : ''}`} aria-pressed={(props.playerLeds() & (1 << index)) !== 0 ? 'true' : 'false'} data-testid={`player-toggle-${index}`} onClick={() => props.onPlayer(index)}>{index + 1}</button>}</For>
    </div>
    <p class="note">Not yet confirmed on hardware.</p>
  </div>;
}

function MicControls(props: StageProps) {
  return <div class="controls">
    <div class="segmented" role="group" aria-label="Mic LED">
      <For each={['off', 'on', 'pulse'] as const}>{(value) => <button class={props.micLed() === value ? 'on' : ''} aria-pressed={props.micLed() === value ? 'true' : 'false'} data-testid={`mic-${value}`} onClick={() => props.onMic(value)}>{value}</button>}</For>
    </div>
    <p class="note">Mute button: {props.latest()?.buttons.mute ? 'pressed' : 'released'}. LED control is not yet confirmed on hardware.</p>
  </div>;
}

function RumbleControls(props: StageProps) {
  return <div class="controls">
    <label class="field">Left motor (strong) <input type="range" min="0" max="255" value={props.rumbleLeft()} data-testid="out-rumble-left" onInput={(event) => props.onRumble(Number(event.currentTarget.value), props.rumbleRight())}/><span class="mono">{fmt3(props.rumbleLeft())}</span></label>
    <label class="field">Right motor (weak) <input type="range" min="0" max="255" value={props.rumbleRight()} data-testid="out-rumble-right" onInput={(event) => props.onRumble(props.rumbleLeft(), Number(event.currentTarget.value))}/><span class="mono">{fmt3(props.rumbleRight())}</span></label>
    <div class="row">
      <button class="button" data-testid="rumble-pulse" onClick={props.onPulse}>Pulse 300 ms</button>
      <button class="button primary" data-testid="rumble-stop" onClick={() => props.onRumble(0, 0)}>Stop</button>
    </div>
    <p class="note">Rumble stops when the page is hidden or closed. Verified on hardware.</p>
  </div>;
}

const TRIGGER_MODES: TriggerMode[] = ['off', 'continuous', 'section', 'vibration'];

function TriggerControls(props: StageProps) {
  const side = () => (props.part() === 'l2' ? 'l2' : 'r2');
  const mode = () => (side() === 'l2' ? props.leftMode() : props.rightMode());

  return <div class="controls">
    <p class="reading mono">{fmt3(props.latest()?.[side()])} / 255</p>
    <div class="segmented" role="group" aria-label="Trigger effect">
      <For each={TRIGGER_MODES}>{(value) => <button class={mode() === value ? 'on' : ''} aria-pressed={mode() === value ? 'true' : 'false'} data-testid={`${side()}-mode-${value}`} onClick={() => props.onTrigger(side(), value)}>{value}</button>}</For>
    </div>
    <label class="field">Force <input type="range" min="0" max="255" value={props.triggerForce()} data-testid="trigger-force" onInput={(event) => props.onForce(Number(event.currentTarget.value))}/><span class="mono">{fmt3(props.triggerForce())}</span></label>
    <p class="note">Effect bytes come from community documentation and are not verified on hardware.</p>
  </div>;
}

function MappingControls(props: { stage: StageProps; id: ButtonId }) {
  const action = (id: ButtonId) => props.stage.mappings()[id] ?? 'none';
  const mapped = () => BUTTON_IDS.filter((id) => action(id) !== 'none');

  return <div class="controls">
    <p class="reading">{pressed(props.stage.latest(), props.id) ? 'Pressed' : 'Released'}</p>
    <label class="field">When pressed
      <select data-testid="mapping-action" value={action(props.id)} onChange={(event) => props.stage.onMapping(props.id, MAPPING_ORDER.find((value) => value === event.currentTarget.value) ?? 'none')}>
        <For each={MAPPING_ORDER}>{(value) => <option value={value}>{MAPPING_LABELS[value]}</option>}</For>
      </select>
    </label>
    <Show when={mapped().length > 0}>
      <ul class="mapping-list" data-testid="mapping-list">
        <For each={mapped()}>{(id) => <li><span>{BUTTON_LABELS[id]}</span><span>{MAPPING_LABELS[action(id)]}</span></li>}</For>
      </ul>
      <button class="link" data-testid="mapping-reset" onClick={props.stage.onResetMappings}>Clear all mappings</button>
    </Show>
    <p class="note">Mappings work inside this page only. They do not remap the controller for Windows or games.</p>
  </div>;
}
