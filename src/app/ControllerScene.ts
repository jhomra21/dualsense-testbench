import {
  ACESFilmicToneMapping, Box3, BoxGeometry, CircleGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PMREMGenerator,
  Raycaster, Scene, SphereGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, type Material, type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { ButtonId } from '../protocol/constants';
import type { MicLed } from '../protocol/output';
import type { ParsedReport } from '../protocol/types';

/** Everything the scene draws, read once per frame. */
export interface SceneState {
  report: ParsedReport | undefined;
  lightbar: string;
  playerLeds: number;
  micLed: MicLed;
  rumbleLeft: number;
  rumbleRight: number;
  selected: string;
}

/** Canvas-relative point in the 1400 x 720 overlay space, or null when the anchor is behind the camera. */
export type Projected = { x: number; y: number } | null;

export const OVERLAY = { width: 1400, height: 720 } as const;

const PRESS_DEPTH = 0.014;

const STICK_TILT = 0.3;

const TRIGGER_TRAVEL = -0.42;

const RUMBLE_SHAKE = 0.006;

const PRESSABLE: readonly ButtonId[] = ['up', 'down', 'left', 'right', 'square', 'cross', 'circle', 'triangle', 'l1', 'r1', 'create', 'options', 'ps', 'touchpad', 'mute'];

/** Model-space points (x right, y toward the top edge, z out of the face) for parts that are painted on the body, not separate meshes. */
const BODY_ANCHORS = new Map<string, readonly [number, number, number]>([
  ['lightbar', [-0.405, 0.36, 0.27]],
  ['players', [0.05, 0.168, 0.292]],
  ['speaker', [0, 0.13, 0.285]],
  ['rumble', [-0.78, -0.38, 0.1]],
]);

/** Callouts that describe a group of parts point at one member. */
const ANCHOR_PART = new Map([['up', 'left'], ['triangle', 'circle'], ['mic-led', 'mute']]);

const HIGHLIGHT = { pressed: new Color('#e0301e'), selected: new Color('#ff8a7a'), micOn: new Color('#ff8a2a') } as const;

interface PartNode {
  node: Object3D;
  base: Vector3;
  /** Top-centre of the part's geometry, in the part's local space. */
  top: Vector3;
  highlight: MeshBasicMaterial;
}

function highlightMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ color: HIGHLIGHT.pressed, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}

/** Body-shell regions in model space, checked in order: |x| range, y range, minimum z. */
const BODY_REGIONS: readonly { part: string; ax: readonly [number, number]; y: readonly [number, number]; z: number }[] = [
  { part: 'speaker', ax: [0, 0.12], y: [0.1, 0.17], z: 0.2 },
  { part: 'lightbar', ax: [0.36, 0.46], y: [0.2, 0.62], z: 0.2 },
  { part: 'rumble', ax: [0.45, 2], y: [-2, -0.15], z: -2 },
];

const within = (value: number, [low, high]: readonly [number, number]) => value > low && value < high;

/** Classifies a click on the body shell by where it landed. */
function bodyRegion(point: Vector3): string | null {
  return BODY_REGIONS.find((region) => within(Math.abs(point.x), region.ax) && within(point.y, region.y) && point.z > region.z)?.part ?? null;
}

export class ControllerScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, OVERLAY.width / OVERLAY.height, 0.1, 50);
  private readonly controls: OrbitControls;
  private readonly model = new Group();
  private readonly parts = new Map<string, PartNode>();
  private readonly lightbarMaterials: MeshStandardMaterial[] = [];
  private readonly playerLeds: MeshBasicMaterial[] = [];
  private readonly touchDots: Mesh[] = [];
  private readonly raycaster = new Raycaster();
  private readonly resize: ResizeObserver;
  private frame = 0;
  private down: { x: number; y: number } | null = null;
  private drawn: unknown[] = [];
  private dirty = true;

  /** Called after every rendered frame with a projector for callout anchors. */
  onFrame: ((project: (part: string) => Projected) => void) | null = null;

  /** Called when the user clicks a part of the model. */
  onPick: ((part: string) => void) | null = null;

  private constructor(private readonly canvas: HTMLCanvasElement, private readonly read: () => SceneState) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.scene.environment = new PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.camera.up.set(0, 1, 0);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.minDistance = 2.4;
    this.controls.maxDistance = 7;
    this.resetView();
    this.scene.add(this.model);
    this.controls.addEventListener('change', this.invalidate);
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(canvas);
    canvas.addEventListener('pointerdown', this.pointerDown);
    canvas.addEventListener('pointerup', this.pointerUp);
  }

  /** Throws when WebGL is unavailable or the model cannot be loaded. */
  static async create(canvas: HTMLCanvasElement, url: string, read: () => SceneState): Promise<ControllerScene> {
    const scene = new ControllerScene(canvas, read);

    try {
      await scene.load(url);
    } catch (error) {
      scene.dispose();
      throw error;
    }

    scene.fit();
    scene.frame = requestAnimationFrame(scene.tick);

    return scene;
  }

  resetView(): void {
    this.camera.position.set(0, 1.25, 3.45);
    this.controls.target.set(0, 0.05, 0);
    this.controls.update();
    this.dirty = true;
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.canvas.removeEventListener('pointerdown', this.pointerDown);
    this.canvas.removeEventListener('pointerup', this.pointerUp);
    this.controls.removeEventListener('change', this.invalidate);
    this.controls.dispose();
    this.renderer.dispose();
  }

  private async load(url: string): Promise<void> {
    const gltf = await new GLTFLoader().loadAsync(url);
    const root = gltf.scene.getObjectByName('DualSense');

    if (!root) throw new Error('The controller model has no DualSense root node.');

    this.model.add(root);
    // Collect first: adopt() adds highlight meshes, which a live traversal would then visit again.
    const objects: Object3D[] = [];
    root.traverse((object) => objects.push(object));
    objects.forEach((object) => this.adopt(object));
    this.addPlayerLeds();
    this.addTouchDots();
    this.addStickWells();
  }

  private adopt(object: Object3D): void {
    if (object instanceof Mesh) this.collectLightbar(object.material);

    if (object.parent?.name !== 'DualSense' || object.name === 'body') return;

    const highlight = highlightMaterial();
    const bounds = new Box3();

    const meshes: Mesh[] = [];
    object.traverse((child) => { if (child instanceof Mesh) meshes.push(child); });

    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      bounds.union(mesh.geometry.boundingBox ?? new Box3());
      mesh.add(new Mesh(mesh.geometry, highlight));
    }

    const center = bounds.getCenter(new Vector3());
    this.parts.set(object.name, { node: object, base: object.position.clone(), top: new Vector3(center.x, center.y, bounds.max.z), highlight });
  }

  private collectLightbar(material: Material | Material[]): void {
    for (const item of Array.isArray(material) ? material : [material]) {
      if (item instanceof MeshStandardMaterial && item.emissiveMap && !this.lightbarMaterials.includes(item)) {
        this.lightbarMaterials.push(item);
        // Keep the light bar colour exact; ACES tone mapping would wash a saturated colour toward white.
        item.toneMapped = false;
      }
    }
  }

  private addPlayerLeds(): void {
    const geometry = new BoxGeometry(0.022, 0.006, 0.004);

    for (let index = 0; index < 5; index++) {
      const material = new MeshBasicMaterial({ color: '#2b2b30' });
      const led = new Mesh(geometry, material);
      led.position.set(-0.056 + index * 0.028, 0.168, 0.29);
      this.model.add(led);
      this.playerLeds.push(material);
    }
  }

  /** The model leaves an opening under each stick cap; a dark disc fills it so tilting a stick shows the dome, not the inside of the shell. */
  private addStickWells(): void {
    const geometry = new CircleGeometry(0.13, 48);
    const material = new MeshStandardMaterial({ color: '#1c1c21', roughness: 0.7 });

    for (const id of ['l3', 'r3']) {
      const base = this.parts.get(id)?.base;

      if (!base) continue;

      const well = new Mesh(geometry, material);
      well.position.set(base.x, base.y, 0.285);
      this.model.add(well);
    }
  }

  private addTouchDots(): void {
    const geometry = new SphereGeometry(0.024, 16, 12);

    for (let index = 0; index < 2; index++) {
      const dot = new Mesh(geometry, new MeshBasicMaterial({ color: HIGHLIGHT.pressed }));
      dot.visible = false;
      this.model.add(dot);
      this.touchDots.push(dot);
    }
  }

  private fit(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;

    if (width === 0 || height === 0) return;

    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private readonly invalidate = (): void => {
    this.dirty = true;
  };

  /** Values that change what is drawn; a frame renders only when one of them, the camera, or rumble changes. */
  private changed(state: SceneState): boolean {
    const next = [state.report, state.lightbar, state.playerLeds, state.micLed, state.rumbleLeft, state.rumbleRight, state.selected];
    const same = next.every((value, index) => value === this.drawn[index]);
    this.drawn = next;

    return !same;
  }

  // Rendering on demand keeps an idle page cheap: a constant 60 fps loop starves software-rendered WebGL and drains laptop batteries.
  private readonly tick = (time: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    const state = this.read();
    this.controls.update();
    const rumbling = state.rumbleLeft + state.rumbleRight > 0;

    if (!this.changed(state) && !this.dirty && !rumbling) return;

    this.dirty = rumbling;
    this.applyButtons(state);
    this.applyAnalog(state.report);
    this.applyLights(state);
    this.applyTouch(state.report);
    this.applyRumble(state, time);
    this.renderer.render(this.scene, this.camera);
    this.onFrame?.((part) => this.project(part));
  };

  private applyButtons(state: SceneState): void {
    for (const id of PRESSABLE) {
      const part = this.parts.get(id);

      if (!part) continue;

      const pressed = state.report?.buttons[id] ?? false;
      part.node.position.z = part.base.z - (pressed ? PRESS_DEPTH : 0);
      this.paint(part, id, pressed, state);
    }

    for (const id of ['l2', 'r2', 'l3', 'r3'] as const) {
      const part = this.parts.get(id);

      if (part) this.paint(part, id, state.report?.buttons[id] ?? false, state);
    }
  }

  private paint(part: PartNode, id: string, pressed: boolean, state: SceneState): void {
    const micOn = id === 'mute' && state.micLed !== 'off';
    const selected = state.selected === id || (id === 'mute' && state.selected === 'mic-led');
    part.highlight.color.copy(pressed ? HIGHLIGHT.pressed : micOn ? HIGHLIGHT.micOn : HIGHLIGHT.selected);
    part.highlight.opacity = pressed ? 0.62 : micOn ? 0.75 : selected ? 0.3 : 0;
  }

  private applyAnalog(report: ParsedReport | undefined): void {
    this.tilt('l3', report?.lx, report?.ly, report?.buttons.l3);
    this.tilt('r3', report?.rx, report?.ry, report?.buttons.r3);
    this.pull('l2', report?.l2);
    this.pull('r2', report?.r2);
  }

  private tilt(id: string, x = 128, y = 128, clicked = false): void {
    const part = this.parts.get(id);

    if (!part) return;

    part.node.rotation.set(((y - 128) / 128) * STICK_TILT, ((x - 128) / 128) * STICK_TILT, 0);
    part.node.position.z = part.base.z - (clicked ? PRESS_DEPTH : 0);
  }

  private pull(id: string, value = 0): void {
    const part = this.parts.get(id);

    if (part) part.node.rotation.x = (value / 255) * TRIGGER_TRAVEL;
  }

  private applyLights(state: SceneState): void {
    for (const material of this.lightbarMaterials) {
      material.emissive.set(state.lightbar);
      material.emissiveIntensity = 1;
    }

    this.playerLeds.forEach((material, index) => material.color.set(state.playerLeds & (1 << index) ? '#ffffff' : '#2b2b30'));
  }

  private applyTouch(report: ParsedReport | undefined): void {
    this.touchDots.forEach((dot, index) => {
      const touch = report?.touch[index];
      dot.visible = touch?.active ?? false;

      if (touch?.active) dot.position.set(-0.39 + (touch.x / 1920) * 0.78, 0.62 - (touch.y / 1080) * 0.42, 0.33);
    });
  }

  private applyRumble(state: SceneState, time: number): void {
    const strength = (state.rumbleLeft + state.rumbleRight) / 510;
    this.model.position.set(Math.sin(time * 0.09) * strength * RUMBLE_SHAKE, Math.cos(time * 0.11) * strength * RUMBLE_SHAKE, 0);
  }

  private anchor(part: string): Vector3 | null {
    const fixed = BODY_ANCHORS.get(part);

    if (fixed) return this.model.localToWorld(new Vector3(...fixed));

    const node = this.parts.get(ANCHOR_PART.get(part) ?? part);

    return node ? node.node.localToWorld(node.top.clone()) : null;
  }

  private project(part: string): Projected {
    const point = this.anchor(part)?.project(this.camera);

    if (!point || point.z > 1) return null;

    return { x: ((point.x + 1) / 2) * OVERLAY.width, y: ((1 - point.y) / 2) * OVERLAY.height };
  }

  private readonly pointerDown = (event: PointerEvent): void => {
    this.down = { x: event.clientX, y: event.clientY };
  };

  private readonly pointerUp = (event: PointerEvent): void => {
    const start = this.down;
    this.down = null;

    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;

    const part = this.pick(event);

    if (part) this.onPick?.(part);
  };

  private pick(event: PointerEvent): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const pointer = new Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(pointer, this.camera);
    const hit = this.raycaster.intersectObject(this.model, true).find((item) => !(item.object instanceof Mesh && item.object.material instanceof MeshBasicMaterial && item.object.material.transparent));

    if (!hit) return null;

    for (let object: Object3D | null = hit.object; object; object = object.parent) {
      if (object.parent?.name === 'DualSense' && object.name !== 'body') return object.name;
    }

    return bodyRegion(this.model.worldToLocal(hit.point.clone()));
  }
}
