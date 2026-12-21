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

const OFFSET_Y = 40;

const mirror = (path: string) => path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_m, x: string, y: string) => `${1000 - Number(x)} ${y}`);

// Top-view outline in a 1000-wide local space; proportions follow product photos, not Sony artwork.
const SHELL = 'M500 80 C590 78 650 76 700 80 C770 84 830 92 858 120 C890 150 905 200 908 260 C912 330 905 420 892 480 C880 540 850 600 800 608 C760 614 730 590 712 556 C692 516 670 470 630 452 C590 438 545 438 500 438 C455 438 410 438 370 452 C330 470 308 516 288 556 C270 590 240 614 200 608 C150 600 120 540 108 480 C95 420 88 330 92 260 C95 200 110 150 142 120 C170 92 230 84 300 80 C350 76 410 78 500 80 Z';

const CORE = 'M338 128 C318 200 280 250 276 318 C272 380 296 432 330 470 L670 470 C704 432 728 380 724 318 C720 250 682 200 662 128 C658 180 646 222 628 250 C590 262 410 262 372 250 C354 222 342 180 338 128 Z';

const TOUCHPAD = 'M346 84 C420 80 580 80 654 84 C662 140 652 200 628 250 C590 262 410 262 372 250 C348 200 338 140 346 84 Z';

const LIGHT_LEFT = 'M344 150 C347 196 356 226 372 252';

const TRIGGER_LEFT = 'M172 104 C184 74 234 60 298 60 L302 80 C244 80 198 90 172 104 Z';

const SHOULDER_LEFT = 'M142 118 C176 90 236 80 304 78 L306 92 C240 94 186 104 152 128 Z';

const DPAD_PIECE = 'M-13 -48 H13 V-24 L0 -11 L-13 -24 Z';

const DPAD_ARROW = 'M0 -42 L6 -33 H-6 Z';

const DPAD_ROTATION = { up: 0, right: 90, down: 180, left: 270 } as const;

const DPAD_CENTER = { x: 250, y: 196 } as const;

const FACE_CENTER = { x: 750, y: 196 } as const;

const STICKS = { l3: { x: 390, y: 326 }, r3: { x: 610, y: 326 } } as const;

function pressed(report: ParsedReport | undefined, id: ButtonId): boolean {
  return report?.buttons[id] ?? false;
}

function stickOffset(value: number | undefined): number {
  return (((value ?? 128) - 128) / 128) * 14;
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
    <svg class="drawing" viewBox={narrow() ? '270 50 860 620' : '0 0 1400 680'} role="img" aria-label="DualSense controller, live state" data-testid="controller-svg">
      <defs>
        <filter id="glow" x="-200%" y="-50%" width="500%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
        <clipPath id="shell-clip"><path d={SHELL}/></clipPath>
        <clipPath id="l2-clip"><path d={TRIGGER_LEFT}/></clipPath>
        <clipPath id="r2-clip"><path d={mirror(TRIGGER_LEFT)}/></clipPath>
      </defs>
      <g transform={`translate(${OFFSET_X} ${OFFSET_Y})`}>
        <Triggers {...props}/>
        <path class="shell" d={SHELL} data-part="rumble" onClick={() => props.onPart('rumble')}/>
        <g clip-path="url(#shell-clip)"><path class="core" d={CORE}/></g>
        <Shoulders {...props}/>
        <Touchpad {...props}/>
        <Dpad {...props}/>
        <FaceButtons {...props}/>
        <Stick id="l3" x={report()?.lx} y={report()?.ly} props={props}/>
        <Stick id="r3" x={report()?.rx} y={report()?.ry} props={props}/>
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
    <For each={['l2', 'r2'] as const}>{(side) => <g class={`trigger ${props.part() === side ? 'selected' : ''}`} role="button" tabindex="0" aria-label={`${side.toUpperCase()} trigger`} onClick={() => props.onPart(side)} onKeyDown={(event) => { if (event.key === 'Enter') props.onPart(side); }}>
      <path class="trigger-body" d={side === 'l2' ? TRIGGER_LEFT : mirror(TRIGGER_LEFT)}/>
      <rect class="trigger-level" clip-path={`url(#${side}-clip)`} data-testid={`visual-${side}-level`} x={side === 'l2' ? 160 : 690} y={58 + 48 * (1 - level(side))} width={150} height={48 * level(side)}/>
    </g>}</For>
  </g>;
}

function Shoulders(props: StageProps) {
  const shoulder = (id: 'l1' | 'r1') => <path class={`shoulder ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} d={id === 'l1' ? SHOULDER_LEFT : mirror(SHOULDER_LEFT)} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}/>;

  return <g>{shoulder('l1')}{shoulder('r1')}</g>;
}

function Touchpad(props: StageProps) {
  const point = (index: 0 | 1) => {
    const touch = props.latest()?.touch[index];

    return touch?.active ? { x: 360 + (touch.x / 1920) * 280, y: 90 + (touch.y / 1080) * 150 } : null;
  };

  const leds = () => [0, 1, 2, 3, 4].map((index) => <rect class={`player-led ${props.playerLeds() & (1 << index) ? 'lit' : ''}`} x={467 + index * 14} y={266} width={10} height={3} rx={1.5} data-testid={`visual-player-${index}`}/>);

  return <g>
    <path class={`touchpad ${pressed(props.latest(), 'touchpad') ? 'on' : ''} ${props.part() === 'touchpad' ? 'selected' : ''}`} d={TOUCHPAD} role="button" tabindex="0" aria-label="Touchpad" data-testid="visual-touchpad" onClick={() => props.onPart('touchpad')}/>
    <g class={`lightbar ${props.part() === 'lightbar' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Light bar color" data-testid="visual-lightbar" onClick={() => props.onPart('lightbar')}>
      <path class="lightbar-glow" d={LIGHT_LEFT} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-glow" d={mirror(LIGHT_LEFT)} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-line" d={LIGHT_LEFT} stroke={props.lightbar()}/>
      <path class="lightbar-line" d={mirror(LIGHT_LEFT)} stroke={props.lightbar()}/>
    </g>
    <For each={[0, 1] as const}>{(index) => <Show when={point(index)}>{(spot) => <circle class="touch-point" cx={spot().x} cy={spot().y} r={9} data-testid={`visual-touch-${index}`}/>}</Show>}</For>
    <g class={`players ${props.part() === 'players' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Player LEDs" data-testid="visual-player-leds" onClick={() => props.onPart('players')}>
      <rect class="hit" x={458} y={258} width={84} height={18}/>
      {leds()}
    </g>
  </g>;
}

function Dpad(props: StageProps) {
  const arm = (id: 'up' | 'down' | 'left' | 'right') => <g transform={`translate(${DPAD_CENTER.x} ${DPAD_CENTER.y}) rotate(${DPAD_ROTATION[id]})`} class={`key ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}>
    <path class="piece" d={DPAD_PIECE}/>
    <path class="glyph-fill" d={DPAD_ARROW}/>
  </g>;

  return <g>
    <circle class="well" cx={DPAD_CENTER.x} cy={DPAD_CENTER.y} r={56}/>
    {arm('up')}{arm('right')}{arm('down')}{arm('left')}
  </g>;
}

function FaceGlyph(props: { id: 'triangle' | 'circle' | 'cross' | 'square' }) {
  if (props.id === 'triangle') return <path class="glyph" d="M0 -8 L8 6 H-8 Z"/>;

  if (props.id === 'circle') return <circle class="glyph" r={7.5}/>;

  if (props.id === 'cross') return <path class="glyph" d="M-7 -7 L7 7 M7 -7 L-7 7"/>;

  return <rect class="glyph" x={-7} y={-7} width={14} height={14}/>;
}

function FaceButtons(props: StageProps) {
  const face = (id: 'triangle' | 'circle' | 'cross' | 'square', dx: number, dy: number) => <g transform={`translate(${FACE_CENTER.x + dx} ${FACE_CENTER.y + dy})`} class={`key round ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} data-pressed={pressed(props.latest(), id) ? 'true' : 'false'} onClick={() => props.onPart(id)}>
    <circle r={17}/>
    <FaceGlyph id={id}/>
  </g>;

  return <g>
    <circle class="well" cx={FACE_CENTER.x} cy={FACE_CENTER.y} r={60}/>
    {face('triangle', 0, -38)}{face('circle', 38, 0)}{face('cross', 0, 38)}{face('square', -38, 0)}
  </g>;
}

function Stick(props: { id: 'l3' | 'r3'; x: number | undefined; y: number | undefined; props: StageProps }) {
  const center = STICKS[props.id];
  const on = () => pressed(props.props.latest(), props.id);
  const cx = () => center.x + stickOffset(props.x);
  const cy = () => center.y + stickOffset(props.y);

  return <g class={`stick ${on() ? 'on' : ''} ${props.props.part() === props.id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[props.id]} data-testid={`visual-${props.id}-stick`} onClick={() => props.props.onPart(props.id)}>
    <circle class="stick-well" cx={center.x} cy={center.y} r={52}/>
    <circle class="stick-cap" cx={cx()} cy={cy()} r={38}/>
    <circle class="stick-dimple" cx={cx()} cy={cy()} r={27}/>
  </g>;
}

function CenterControls(props: StageProps) {
  const small = (id: 'create' | 'options') => <g class={`key pill ${pressed(props.latest(), id) ? 'on' : ''} ${props.part() === id ? 'selected' : ''}`} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} transform={`translate(${id === 'create' ? 318 : 682} 108) rotate(${id === 'create' ? -12 : 12})`} onClick={() => props.onPart(id)}>
    <rect x={-6} y={-15} width={12} height={30} rx={6}/>
  </g>;

  const micLit = () => props.micLed() !== 'off';
  const holes = [0, 1, 2].flatMap((row) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((col) => ({ x: 476 + col * 6 + (row % 2) * 3, y: 284 + row * 6 })));

  return <g>
    {small('create')}{small('options')}
    <g class="speaker" role="button" tabindex="0" aria-label="Speaker" data-testid="visual-speaker" onClick={() => props.onPart('speaker')}>
      <rect class="hit" x={470} y={278} width={60} height={22}/>
      <For each={holes}>{(hole) => <circle cx={hole.x} cy={hole.y} r={1.3}/>}</For>
    </g>
    <g class={`key round ps ${pressed(props.latest(), 'ps') ? 'on' : ''} ${props.part() === 'ps' ? 'selected' : ''}`} transform="translate(500 356)" role="button" tabindex="0" aria-label="PS button" data-testid="visual-ps" onClick={() => props.onPart('ps')}>
      <circle r={15}/>
      <text class="ps-text" y={3.5}>PS</text>
    </g>
    <g class={`key pill mute ${pressed(props.latest(), 'mute') ? 'on' : ''} ${props.part() === 'mute' || props.part() === 'mic-led' ? 'selected' : ''}`} role="button" tabindex="0" aria-label="Mic mute button" data-testid="visual-mute" onClick={() => props.onPart('mic-led')}>
      <rect x={483} y={388} width={34} height={11} rx={5.5}/>
      <rect class={`mic-led ${micLit() ? 'lit' : ''}`} x={491} y={392} width={18} height={3} rx={1.5} data-testid="visual-mic-led"/>
    </g>
  </g>;
}

interface Callout {
  part: Part;
  group?: readonly Part[];
  label: string;
  /** Rule from x1 to x2 at y; text sits above the rule, or below it when `below` is set. */
  x1: number; x2: number; y: number;
  anchor: 'start' | 'end';
  below?: boolean;
  /** Leader runs from (fx, y) to the target (tx, ty), in canvas coordinates. */
  fx: number; tx: number; ty: number;
  value: (report: ParsedReport | undefined, props: StageProps) => string;
}

const fmt3 = (value: number | undefined) => String(value ?? '—').padStart(3, ' ');

const DPAD_NAMES = { N: 'up', NE: 'up-right', E: 'right', SE: 'down-right', S: 'down', SW: 'down-left', W: 'left', NW: 'up-left', none: 'released' } satisfies Record<Dpad, string>;

const FACE_IDS = ['triangle', 'circle', 'cross', 'square'] as const;

const at = (x: number, y: number) => ({ tx: x + OFFSET_X, ty: y + OFFSET_Y });

const left = (y: number) => ({ x1: 24, x2: 236, y, anchor: 'start' as const, fx: 236 });

const right = (y: number) => ({ x1: 1164, x2: 1376, y, anchor: 'end' as const, fx: 1164 });

const pressText = (r: ParsedReport | undefined, id: ButtonId) => (r?.buttons[id] ? 'pressed' : 'released');

// Rows on each side follow the vertical order of their targets so no two leaders cross or pass over a control.
const CALLOUTS: Callout[] = [
  { part: 'l2', label: 'L2 trigger', ...left(62), ...at(236, 76), value: (r) => `${fmt3(r?.l2)} / 255` },
  { part: 'l1', label: 'L1', ...left(122), ...at(200, 102), value: (r) => pressText(r, 'l1') },
  { part: 'create', label: 'Create', ...left(182), ...at(312, 112), value: (r) => pressText(r, 'create') },
  { part: 'up', group: ['up', 'down', 'left', 'right'], label: 'Directional buttons', ...left(242), ...at(202, 196), value: (r) => DPAD_NAMES[r?.dpad ?? 'none'] },
  { part: 'lightbar', label: 'Light bar', ...left(302), ...at(358, 226), value: (_r, p) => p.lightbar().toUpperCase() },
  { part: 'l3', label: 'Left stick', ...left(380), ...at(338, 326), value: (r) => `x ${fmt3(r?.lx)} · y ${fmt3(r?.ly)}${r?.buttons.l3 ? ' · L3' : ''}` },
  { part: 'rumble', label: 'Rumble motors', ...left(500), ...at(170, 500), value: (_r, p) => `L ${fmt3(p.rumbleLeft())} · R ${fmt3(p.rumbleRight())}` },
  { part: 'r2', label: 'R2 trigger', ...right(62), ...at(764, 76), value: (r) => `${fmt3(r?.r2)} / 255` },
  { part: 'r1', label: 'R1', ...right(122), ...at(800, 102), value: (r) => pressText(r, 'r1') },
  { part: 'options', label: 'Options', ...right(182), ...at(688, 112), value: (r) => pressText(r, 'options') },
  { part: 'triangle', group: FACE_IDS, label: 'Action buttons', ...right(242), ...at(805, 196), value: (r) => FACE_IDS.filter((id) => r?.buttons[id]).join(' + ') || 'released' },
  { part: 'r3', label: 'Right stick', ...right(380), ...at(662, 326), value: (r) => `x ${fmt3(r?.rx)} · y ${fmt3(r?.ry)}${r?.buttons.r3 ? ' · R3' : ''}` },
  { part: 'touchpad', label: 'Touchpad', x1: 610, x2: 790, y: 66, anchor: 'start', fx: 700, ...at(500, 150), value: (r) => (r?.touch.filter((t) => t.active).map((t) => `${t.x},${t.y}`).join(' · ') || (r?.buttons.touchpad ? 'clicked' : 'no touch')) },
  { part: 'players', label: 'Player LEDs', x1: 560, x2: 680, y: 536, anchor: 'start', below: true, fx: 640, ...at(470, 270), value: (_r, p) => litPlayers(p.playerLeds()) },
  { part: 'mic-led', group: ['mic-led', 'mute'], label: 'Mic mute and LED', x1: 700, x2: 846, y: 536, anchor: 'start', below: true, fx: 740, ...at(517, 398), value: (r, p) => `${pressText(r, 'mute')} · LED ${p.micLed()}` },
];

function litPlayers(mask: number): string {
  const lit = [1, 2, 3, 4, 5].filter((n) => mask & (1 << (n - 1)));

  return lit.length ? `lit ${lit.join(', ')}` : 'all off';
}

function Callouts(props: StageProps) {
  return <g class="callouts">
    <For each={CALLOUTS}>{(c) => {
      const textX = c.anchor === 'start' ? c.x1 : c.x2;
      const labelY = c.below ? c.y + 20 : c.y - 27;
      const valueY = c.below ? c.y + 39 : c.y - 8;
      const selected = () => (c.group ?? [c.part]).includes(props.part());

      return <g class={`callout ${selected() ? 'selected' : ''}`} role="button" tabindex="0" aria-label={`Select ${c.label}`} data-testid={`callout-${c.part}`} onClick={() => props.onPart(c.part)} onKeyDown={(event) => { if (event.key === 'Enter') props.onPart(c.part); }}>
        <rect class="hit" x={c.x1} y={c.below ? c.y : c.y - 46} width={c.x2 - c.x1} height={48}/>
        <path class="leader" d={`M${c.fx} ${c.y} L${c.tx} ${c.ty}`}/>
        <circle class="leader-end" cx={c.tx} cy={c.ty} r={2.5}/>
        <line class="rule" x1={c.x1} x2={c.x2} y1={c.y} y2={c.y}/>
        <text class="callout-label" x={textX} y={labelY} text-anchor={c.anchor}>{c.label}</text>
        <text class="callout-value" x={textX} y={valueY} text-anchor={c.anchor} data-testid={`value-${c.part}`}>{c.value(props.latest(), props)}</text>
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
