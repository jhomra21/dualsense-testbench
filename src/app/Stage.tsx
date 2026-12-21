import { createSignal, For, onCleanup, Show, type Accessor } from 'solid-js';
import { BUTTON_IDS, BUTTON_LABELS, type ButtonId } from '../protocol/constants';
import { AUDIO } from '../protocol/constants';
import type { AudioOutput, MicLed, TriggerEffect } from '../protocol/output';
import type { Dpad, ParsedReport } from '../protocol/types';
import type { MappingAction } from './Views';
import photoUrl from '../assets/dualsense.webp';
import type { ControllerScene, Projected, SceneState } from './ControllerScene';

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
  audio: Accessor<AudioOutput | null>;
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
  onAudio: (value: AudioOutput | null) => void;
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

// Photo: "Playstation 5 DualSense controller in Midnight Black, 2026-02-07 (front)" by Chris Woodrich, Wikimedia Commons, CC BY-SA 4.0.
// Background removed and resized for this project; the adapted image is shared under the same license (see src/assets/CREDITS.md).
const PHOTO = { x: 270, y: 90, width: 860, height: 605, scale: 860 / 1600 } as const;

/** Maps a point on the 1600x1125 photo to canvas coordinates. */
const at = (ix: number, iy: number) => ({ tx: Math.round(PHOTO.x + ix * PHOTO.scale), ty: Math.round(PHOTO.y + iy * PHOTO.scale) });

const MIRROR_X = 1632;

const mirror = (path: string) => path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_m, x: string, y: string) => `${MIRROR_X - Number(x)} ${y}`);

const TOUCHPAD = 'M500 22 H1118 C1110 140 1095 236 1066 292 H568 C540 236 512 140 500 22 Z';

const LIGHT_LEFT = 'M494 44 C503 150 522 240 566 292';

const SHOULDER_LEFT = 'M215 70 C250 30 320 16 400 18';

const GRIP_LEFT = 'M70 520 C40 720 70 960 150 1100 L330 1080 C360 920 410 780 470 690 L330 600 Z';

const DPAD = { up: [322, 165], down: [330, 320], left: [245, 238], right: [405, 232] } as const;

const FACE = { triangle: [1302, 138], circle: [1424, 242], cross: [1316, 352], square: [1196, 240] } as const;

const STICKS = { l3: [582, 428], r3: [1082, 426] } as const;

const GAUGE = { l2: 377, r2: 904, width: 120, y: 34, height: 16 } as const;

function pressed(report: ParsedReport | undefined, id: ButtonId): boolean {
  return report?.buttons[id] ?? false;
}

function stickOffset(value: number | undefined): number {
  return (((value ?? 128) - 128) / 128) * 64;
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

type Leader = { path: SVGPathElement; dot: SVGCircleElement; fx: number; y: number };

const PICKABLE: readonly Part[] = [...BUTTON_IDS, 'lightbar', 'players', 'mic-led', 'rumble', 'speaker'];

/** Maps a picked mesh or body region to the part the inspector shows. The mute button opens the mic LED controls, like the photo. */
function toPart(name: string): Part | null {
  if (name === 'mute') return 'mic-led';

  return PICKABLE.find((part) => part === name) ?? null;
}

function sceneState(props: StageProps): SceneState {
  return { report: props.latest(), lightbar: props.lightbar(), playerLeds: props.playerLeds(), micLed: props.micLed(), rumbleLeft: props.rumbleLeft(), rumbleRight: props.rumbleRight(), selected: props.part() };
}

function moveLeaders(leaders: Map<Part, Leader>, project: (part: string) => Projected): void {
  for (const [part, leader] of leaders) {
    const point = project(part);
    leader.path.style.visibility = point ? '' : 'hidden';
    leader.dot.style.visibility = point ? '' : 'hidden';

    if (!point) continue;

    leader.path.setAttribute('d', `M${leader.fx} ${leader.y} L${point.x.toFixed(1)} ${point.y.toFixed(1)}`);
    leader.dot.setAttribute('cx', point.x.toFixed(1));
    leader.dot.setAttribute('cy', point.y.toFixed(1));
  }
}

const MODEL_URL = `${import.meta.env.BASE_URL}models/dualsense.glb`;

function Figure(props: StageProps) {
  const report = () => props.latest();
  const narrow = useNarrow();
  const [scene, setScene] = createSignal<ControllerScene | null>(null);
  const [modelError, setModelError] = createSignal('');
  const leaders = new Map<Part, Leader>();
  let disposed = false;

  // The photo is only the fallback for when WebGL or the model is unavailable. While the model loads the photo stays invisible
  // (but present for keyboard and test access), so a black photo never flashes before the white model.
  const startScene = (canvas: HTMLCanvasElement) => queueMicrotask(() => {
    void import('./ControllerScene')
      .then(({ ControllerScene }) => ControllerScene.create(canvas, MODEL_URL, () => sceneState(props)))
      .then((created) => {
        if (disposed) { created.dispose();

 return; }

        created.onPick = (name) => {
          const part = toPart(name);

          if (part) props.onPart(part);
        };


        created.onFrame = (project) => moveLeaders(leaders, project);
        setScene(created);
      }, (error: Error) => setModelError(error.message));
  });

  onCleanup(() => { disposed = true; scene()?.dispose(); });

  const modelState = () => (scene() ? 'ready' : modelError() ? 'photo' : 'loading');

  return <figure class="figure" data-testid="controller-figure" data-model={modelState()} data-model-error={modelError() || undefined}>
    <div class="viewport">
      <canvas class={`model-canvas ${scene() ? 'ready' : ''}`} ref={startScene} aria-hidden="true"/>
      <svg class="drawing" viewBox={narrow() && !scene() ? '260 24 880 680' : '0 0 1400 720'} role="img" aria-label="DualSense controller, live state" data-testid="controller-svg">
        <defs>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter>
        </defs>
        <TriggerGauges {...props}/>
        <Show when={!scene()}><PhotoLayer {...props}/></Show>
        <Show when={!narrow()}><Callouts stage={props} leaders={leaders}/></Show>
      </svg>
    </div>
    <Show when={scene()}>{(ready) => <PartList {...props} onReset={() => ready().resetView()}/>}</Show>
    <figcaption class="caption">
      <Show when={scene()} fallback={<span>Photo: Chris Woodrich, <a href="https://commons.wikimedia.org/wiki/File:Playstation_5_DualSense_controller_in_Midnight_Black,_2026-02-07_(front).jpg">Wikimedia Commons</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>. Background removed.</span>}>
        <span>Drag to turn, scroll to zoom, click a part. Model: <a href="https://sketchfab.com/3d-models/playstation-5-dualsense-878c1f882808477ab81c2fe86d5a3936">"Playstation 5 Dualsense"</a> by AHarmlessPotato, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, split into moving parts.</span>
      </Show>
      <span class="mono" data-testid="live-meta">{report() ? `seq ${report()!.seq} · ${props.hz() ?? '—'} Hz` : 'no report stream'}</span>
    </figcaption>
  </figure>;
}

/** Keyboard and screen-reader access to the parts of the 3D model, which a canvas cannot expose. */
function PartList(props: StageProps & { onReset: () => void }) {
  const label = (part: Part) => PART_TITLES[part] ?? (isButton(part) ? BUTTON_LABELS[part] : part);

  return <div class="part-list">
    <button class="link" data-testid="reset-view" onClick={props.onReset}>Reset view</button>
    <ul class="sr-only" aria-label="Controller parts">
      <For each={PICKABLE.filter((part) => part !== 'mute')}>{(part) => <li><button data-testid={part === 'mic-led' ? 'visual-mute' : `visual-${part === 'players' ? 'player-leds' : part}`} data-pressed={isButton(part) && pressed(props.latest(), part) ? 'true' : 'false'} onClick={() => props.onPart(part)}>{label(part)}</button></li>}</For>
    </ul>
  </div>;
}

function PhotoLayer(props: StageProps) {
  const report = () => props.latest();

  return <>
    <image class="photo" href={photoUrl} x={PHOTO.x} y={PHOTO.y} width={PHOTO.width} height={PHOTO.height}/>
    <g class="overlay" transform={`translate(${PHOTO.x} ${PHOTO.y}) scale(${PHOTO.scale})`}>
      <Grips {...props}/>
      <Shoulders {...props}/>
      <Touchpad {...props}/>
      <Dpad {...props}/>
      <FaceButtons {...props}/>
      <Stick id="l3" x={report()?.lx} y={report()?.ly} props={props}/>
      <Stick id="r3" x={report()?.rx} y={report()?.ry} props={props}/>
      <CenterControls {...props}/>
    </g>
  </>;
}

function cls(base: string, on: boolean, selected: boolean): string {
  return `${base}${on ? ' on' : ''}${selected ? ' selected' : ''}`;
}

function TriggerGauges(props: StageProps) {
  const level = (side: 'l2' | 'r2') => (props.latest()?.[side] ?? 0) / 255;

  return <g class="gauges">
    <For each={['l2', 'r2'] as const}>{(side) => <g class={cls('gauge', false, props.part() === side)} role="button" tabindex="0" aria-label={`${side.toUpperCase()} trigger`} onClick={() => props.onPart(side)} onKeyDown={(event) => { if (event.key === 'Enter') props.onPart(side); }}>
      <rect class="hit" x={GAUGE[side] - 6} y={GAUGE.y - 10} width={GAUGE.width + 12} height={GAUGE.height + 20}/>
      <rect class="gauge-track" x={GAUGE[side]} y={GAUGE.y} width={GAUGE.width} height={GAUGE.height}/>
      <rect class="gauge-fill" data-testid={`visual-${side}-level`} x={side === 'l2' ? GAUGE[side] + GAUGE.width * (1 - level(side)) : GAUGE[side]} y={GAUGE.y} width={GAUGE.width * level(side)} height={GAUGE.height}/>
    </g>}</For>
  </g>;
}

function Grips(props: StageProps) {
  const strength = (side: 'left' | 'right') => (side === 'left' ? props.rumbleLeft() : props.rumbleRight()) / 255;

  return <g class={cls('grips', false, props.part() === 'rumble')} role="button" tabindex="0" aria-label="Rumble motors" data-testid="visual-rumble" onClick={() => props.onPart('rumble')}>
    <path class="grip" d={GRIP_LEFT} style={{ 'fill-opacity': 0.55 * strength('left') }}/>
    <path class="grip" d={mirror(GRIP_LEFT)} style={{ 'fill-opacity': 0.55 * strength('right') }}/>
  </g>;
}

function Shoulders(props: StageProps) {
  const shoulder = (id: 'l1' | 'r1') => <path class={cls('shoulder', pressed(props.latest(), id), props.part() === id)} d={id === 'l1' ? SHOULDER_LEFT : mirror(SHOULDER_LEFT)} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}/>;

  return <g>{shoulder('l1')}{shoulder('r1')}</g>;
}

function Touchpad(props: StageProps) {
  const point = (index: 0 | 1) => {
    const touch = props.latest()?.touch[index];

    return touch?.active ? { x: 520 + (touch.x / 1920) * 580, y: 30 + (touch.y / 1080) * 250 } : null;
  };

  return <g>
    <path class={cls('zone touchpad', pressed(props.latest(), 'touchpad'), props.part() === 'touchpad')} d={TOUCHPAD} role="button" tabindex="0" aria-label="Touchpad" data-testid="visual-touchpad" onClick={() => props.onPart('touchpad')}/>
    <g class={cls('lightbar', false, props.part() === 'lightbar')} role="button" tabindex="0" aria-label="Light bar color" data-testid="visual-lightbar" onClick={() => props.onPart('lightbar')}>
      <path class="lightbar-glow" d={LIGHT_LEFT} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-glow" d={mirror(LIGHT_LEFT)} stroke={props.lightbar()} filter="url(#glow)"/>
      <path class="lightbar-line" d={LIGHT_LEFT} stroke={props.lightbar()}/>
      <path class="lightbar-line" d={mirror(LIGHT_LEFT)} stroke={props.lightbar()}/>
    </g>
    <For each={[0, 1] as const}>{(index) => <Show when={point(index)}>{(spot) => <circle class="touch-point" cx={spot().x} cy={spot().y} r={18} data-testid={`visual-touch-${index}`}/>}</Show>}</For>
    <g class={cls('players', false, props.part() === 'players')} role="button" tabindex="0" aria-label="Player LEDs" data-testid="visual-player-leds" onClick={() => props.onPart('players')}>
      <rect class="hit" x={752} y={292} width={136} height={30}/>
      <For each={[0, 1, 2, 3, 4]}>{(index) => <rect class={`player-led ${props.playerLeds() & (1 << index) ? 'lit' : ''}`} x={764 + index * 24} y={303} width={18} height={8} rx={4} data-testid={`visual-player-${index}`}/>}</For>
    </g>
  </g>;
}

function Dpad(props: StageProps) {
  return <g>
    <For each={['up', 'right', 'down', 'left'] as const}>{(id) => <circle class={cls('zone', pressed(props.latest(), id), props.part() === id)} cx={DPAD[id][0]} cy={DPAD[id][1]} r={46} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}/>}</For>
  </g>;
}

function FaceButtons(props: StageProps) {
  return <g>
    <For each={['triangle', 'circle', 'cross', 'square'] as const}>{(id) => <circle class={cls('zone', pressed(props.latest(), id), props.part() === id)} cx={FACE[id][0]} cy={FACE[id][1]} r={52} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} data-pressed={pressed(props.latest(), id) ? 'true' : 'false'} onClick={() => props.onPart(id)}/>}</For>
  </g>;
}

function Stick(props: { id: 'l3' | 'r3'; x: number | undefined; y: number | undefined; props: StageProps }) {
  const [cx, cy] = STICKS[props.id];

  return <g class={cls('stick', pressed(props.props.latest(), props.id), props.props.part() === props.id)} role="button" tabindex="0" aria-label={BUTTON_LABELS[props.id]} data-testid={`visual-${props.id}-stick`} onClick={() => props.props.onPart(props.id)}>
    <circle class="zone" cx={cx} cy={cy} r={96}/>
    <line class="stick-vector" x1={cx} y1={cy} x2={cx + stickOffset(props.x)} y2={cy + stickOffset(props.y)}/>
    <circle class="stick-dot" cx={cx + stickOffset(props.x)} cy={cy + stickOffset(props.y)} r={13}/>
  </g>;
}

function CenterControls(props: StageProps) {
  const small = (id: 'create' | 'options', x: number) => <rect class={cls('zone', pressed(props.latest(), id), props.part() === id)} x={x - 22} y={54} width={44} height={66} rx={22} role="button" tabindex="0" aria-label={BUTTON_LABELS[id]} data-testid={`visual-${id}`} onClick={() => props.onPart(id)}/>;

  return <g>
    {small('create', 442)}{small('options', 1175)}
    <rect class={cls('zone quiet', false, props.part() === 'speaker')} x={748} y={326} width={144} height={58} rx={12} role="button" tabindex="0" aria-label="Speaker" data-testid="visual-speaker" onClick={() => props.onPart('speaker')}/>
    <circle class={cls('zone', pressed(props.latest(), 'ps'), props.part() === 'ps')} cx={822} cy={447} r={54} role="button" tabindex="0" aria-label="PS button" data-testid="visual-ps" onClick={() => props.onPart('ps')}/>
    <g role="button" tabindex="0" aria-label="Mic mute button" data-testid="visual-mute" onClick={() => props.onPart('mic-led')}>
      <rect class={`mic-led ${props.micLed() !== 'off' ? 'lit' : ''}`} x={788} y={538} width={74} height={22} rx={11} data-testid="visual-mic-led"/>
      <rect class={cls('zone', pressed(props.latest(), 'mute'), props.part() === 'mute' || props.part() === 'mic-led')} x={778} y={530} width={94} height={38} rx={19}/>
    </g>
  </g>;
}

interface Callout {
  part: Part;
  group?: readonly Part[];
  label: string;
  /** Rule from x1 to x2 at y; text sits above the rule. */
  x1: number; x2: number; y: number;
  anchor: 'start' | 'end';
  /** Leader runs from (fx, y) to the target (tx, ty), in canvas coordinates. */
  fx: number; tx: number; ty: number;
  value: (report: ParsedReport | undefined, props: StageProps) => string;
}

const fmt3 = (value: number | undefined) => String(value ?? '—').padStart(3, ' ');

const DPAD_NAMES = { N: 'up', NE: 'up-right', E: 'right', SE: 'down-right', S: 'down', SW: 'down-left', W: 'left', NW: 'up-left', none: 'released' } satisfies Record<Dpad, string>;

const FACE_IDS = ['triangle', 'circle', 'cross', 'square'] as const;

const left = (y: number) => ({ x1: 24, x2: 236, y, anchor: 'start' as const, fx: 236 });

const right = (y: number) => ({ x1: 1164, x2: 1376, y, anchor: 'end' as const, fx: 1164 });

const pressText = (r: ParsedReport | undefined, id: ButtonId) => (r?.buttons[id] ? 'pressed' : 'released');

// Rows follow the vertical order of their targets, and each leader was checked against the photo so none crosses a control.
const CALLOUTS: Callout[] = [
  { part: 'l2', label: 'L2 trigger', ...left(50), tx: GAUGE.l2, ty: GAUGE.y + GAUGE.height / 2, value: (r) => `${fmt3(r?.l2)} / 255` },
  { part: 'l1', label: 'L1', ...left(104), ...at(290, 26), value: (r) => pressText(r, 'l1') },
  { part: 'create', label: 'Create', ...left(162), ...at(420, 86), value: (r) => pressText(r, 'create') },
  { part: 'up', group: ['up', 'down', 'left', 'right'], label: 'Directional buttons', ...left(240), ...at(200, 238), value: (r) => DPAD_NAMES[r?.dpad ?? 'none'] },
  { part: 'l3', label: 'Left stick', ...left(330), ...at(488, 428), value: (r) => `x ${fmt3(r?.lx)} · y ${fmt3(r?.ly)}${r?.buttons.l3 ? ' · L3' : ''}` },
  { part: 'rumble', label: 'Rumble motors', ...left(560), ...at(190, 860), value: (_r, p) => `L ${fmt3(p.rumbleLeft())} · R ${fmt3(p.rumbleRight())}` },
  { part: 'lightbar', label: 'Light bar', x1: 528, x2: 640, y: 66, anchor: 'start', fx: 540, ...at(500, 70), value: (_r, p) => p.lightbar().toUpperCase() },
  { part: 'touchpad', label: 'Touchpad', x1: 664, x2: 860, y: 66, anchor: 'start', fx: 700, ...at(800, 130), value: (r) => (r?.touch.filter((t) => t.active).map((t) => `${t.x},${t.y}`).join(' · ') || (r?.buttons.touchpad ? 'clicked' : 'no touch')) },
  { part: 'r2', label: 'R2 trigger', ...right(50), tx: GAUGE.r2 + GAUGE.width, ty: GAUGE.y + GAUGE.height / 2, value: (r) => `${fmt3(r?.r2)} / 255` },
  { part: 'r1', label: 'R1', ...right(96), ...at(1390, 34), value: (r) => pressText(r, 'r1') },
  { part: 'options', label: 'Options', ...right(140), ...at(1198, 70), value: (r) => pressText(r, 'options') },
  { part: 'triangle', group: FACE_IDS, label: 'Action buttons', ...right(240), ...at(1476, 242), value: (r) => FACE_IDS.filter((id) => r?.buttons[id]).join(' + ') || 'released' },
  { part: 'r3', label: 'Right stick', ...right(330), ...at(1176, 426), value: (r) => `x ${fmt3(r?.rx)} · y ${fmt3(r?.ry)}${r?.buttons.r3 ? ' · R3' : ''}` },
  { part: 'mic-led', group: ['mic-led', 'mute'], label: 'Mic mute and LED', x1: 520, x2: 690, y: 610, anchor: 'end', fx: 690, ...at(800, 562), value: (r, p) => `${pressText(r, 'mute')} · LED ${p.micLed()}` },
  { part: 'players', label: 'Player LEDs', x1: 760, x2: 900, y: 560, anchor: 'start', fx: 760, ...at(884, 310), value: (_r, p) => litPlayers(p.playerLeds()) },
];

function litPlayers(mask: number): string {
  const lit = [1, 2, 3, 4, 5].filter((n) => mask & (1 << (n - 1)));

  return lit.length ? `lit ${lit.join(', ')}` : 'all off';
}

/** Leaders start at their photo positions; once the 3D scene runs, it moves every registered leader to its projected part each frame. */
function Callouts(props: { stage: StageProps; leaders: Map<Part, Leader> }) {
  return <g class="callouts">
    <For each={CALLOUTS}>{(c) => {
      const textX = c.anchor === 'start' ? c.x1 : c.x2;
      const selected = () => (c.group ?? [c.part]).includes(props.stage.part());
      let path: SVGPathElement | undefined;

      const register = (dot: SVGCircleElement) => {
        if (path) props.leaders.set(c.part, { path, dot, fx: c.fx, y: c.y });
      };

      return <g class={`callout ${selected() ? 'selected' : ''}`} role="button" tabindex="0" aria-label={`Select ${c.label}`} data-testid={`callout-${c.part}`} onClick={() => props.stage.onPart(c.part)} onKeyDown={(event) => { if (event.key === 'Enter') props.stage.onPart(c.part); }}>
        <rect class="hit" x={c.x1} y={c.y - 46} width={c.x2 - c.x1} height={48}/>
        <path class="leader" ref={(element) => { path = element; }} d={`M${c.fx} ${c.y} L${c.tx} ${c.ty}`}/>
        <circle class="leader-end" ref={register} data-testid={`anchor-${c.part}`} cx={c.tx} cy={c.ty} r={3}/>
        <line class="rule" x1={c.x1} x2={c.x2} y1={c.y} y2={c.y}/>
        <text class="callout-label" x={textX} y={c.y - 27} text-anchor={c.anchor}>{c.label}</text>
        <text class="callout-value" x={textX} y={c.y - 8} text-anchor={c.anchor} data-testid={`value-${c.part}`}>{c.value(props.stage.latest(), props.stage)}</text>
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
    <Show when={part() === 'speaker'}><SpeakerControls {...props}/></Show>
    <Show when={buttonPart()}>{(id) => <MappingControls stage={props} id={id()}/>}</Show>
  </aside>;
}

const PART_TITLES: Partial<Record<Part, string>> = { lightbar: 'Light bar', players: 'Player LEDs', 'mic-led': 'Mic mute and LED', rumble: 'Rumble motors', speaker: 'Speaker and audio jack', l2: 'L2 trigger', r2: 'R2 trigger' };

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

const DRIVER_AUDIO: AudioOutput = { route: 'speaker', speakerVolume: AUDIO.speakerVolumeMax, preampGain: 2, micVolume: null };

function jackText(report: ParsedReport | undefined): string {
  if (!report) return 'No report stream.';

  const plugged = [report.jack.headphones ? 'headphones' : '', report.jack.microphone ? 'microphone' : ''].filter(Boolean);

  return `${plugged.length ? `Jack: ${plugged.join(' and ')} plugged in.` : 'Jack: nothing plugged in.'} Mic ${report.jack.micMuted ? 'muted' : 'not muted'}.`;
}

function SpeakerControls(props: StageProps) {
  const audio = () => props.audio() ?? DRIVER_AUDIO;
  const set = (patch: Partial<AudioOutput>) => props.onAudio({ ...audio(), ...patch });

  return <div class="controls">
    <p class="reading" data-testid="jack-status">{jackText(props.latest())}</p>
    <div class="segmented" role="group" aria-label="Output path">
      <For each={['speaker', 'headphones'] as const}>{(route) => <button class={props.audio()?.route === route ? 'on' : ''} aria-pressed={props.audio()?.route === route ? 'true' : 'false'} data-testid={`route-${route}`} onClick={() => set({ route })}>{route}</button>}</For>
    </div>
    <label class="field">Speaker volume <input type="range" min={AUDIO.speakerVolumeMin} max={AUDIO.speakerVolumeMax} value={audio().speakerVolume} data-testid="speaker-volume" onInput={(event) => set({ speakerVolume: Number(event.currentTarget.value) })}/><span class="mono">0x{audio().speakerVolume.toString(16).toUpperCase()}</span></label>
    <label class="field">Speaker preamp <input type="range" min="0" max="7" value={audio().preampGain} data-testid="preamp-gain" onInput={(event) => set({ preampGain: Number(event.currentTarget.value) })}/><span class="mono">{audio().preampGain}</span></label>
    <label class="field"><input type="checkbox" checked={audio().micVolume !== null} data-testid="mic-gain-enable" onChange={(event) => set({ micVolume: event.currentTarget.checked ? AUDIO.micVolumeMax : null })}/> Set mic gain</label>
    <Show when={audio().micVolume !== null}>
      <label class="field">Mic gain <input type="range" min="0" max={AUDIO.micVolumeMax} value={audio().micVolume ?? 0} data-testid="mic-gain" onInput={(event) => set({ micVolume: Number(event.currentTarget.value) })}/><span class="mono">0x{(audio().micVolume ?? 0).toString(16).toUpperCase()}</span></label>
    </Show>
    <Show when={props.audio()}><button class="link" data-testid="audio-release" onClick={() => props.onAudio(null)}>Stop sending audio settings</button></Show>
    <p class="note">Nothing is sent until you change a setting here. Byte layout and ranges come from the Linux hid-playstation driver (speaker volume 0x3D to 0x64, preamp 2 = +6 dB) and are not yet confirmed on hardware. Use the test tone below to hear the result.</p>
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
