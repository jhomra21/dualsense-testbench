import { Schema } from 'effect';
import { deviceInfo, type DeviceInfo, type Transport } from './transport';
import type { RawReport } from '../protocol/types';

export const BRIDGE_URL = 'ws://127.0.0.1:8765/';

const helloSchema = Schema.Struct({
  type: Schema.Literal('hello'),
  version: Schema.String,
  device: Schema.Struct({ vendorId: Schema.Number, productId: Schema.Number, product: Schema.String }),
});

const errorSchema = Schema.Struct({ type: Schema.Literal('error'), message: Schema.String });

const ackSchema = Schema.Struct({ type: Schema.Literal('ack'), id: Schema.Number, ok: Schema.Boolean, error: Schema.optional(Schema.String) });

const featureSchema = Schema.Struct({ type: Schema.Literal('feature'), id: Schema.Number, ok: Schema.Boolean, hex: Schema.optional(Schema.String), error: Schema.optional(Schema.String) });

type HelloMessage = Schema.Schema.Type<typeof helloSchema>;

type ErrorMessage = Schema.Schema.Type<typeof errorSchema>;

type AckMessage = Schema.Schema.Type<typeof ackSchema>;

type FeatureMessage = Schema.Schema.Type<typeof featureSchema>;

type ServerMessage = HelloMessage | ErrorMessage | AckMessage | FeatureMessage;

type Pending = { resolve: (bytes?: Uint8Array) => void; reject: (error: Error) => void; timer: number };

function decodeServerMessage(text: string): ServerMessage | undefined {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }

  try {
    return Schema.decodeUnknownSync(helloSchema)(raw);
  } catch {
    /* Try the next server message shape. */
  }

  try {
    return Schema.decodeUnknownSync(errorSchema)(raw);
  } catch {
    /* Try the next server message shape. */
  }

  try {
    return Schema.decodeUnknownSync(ackSchema)(raw);
  } catch {
    /* Try the final server message shape. */
  }

  try {
    return Schema.decodeUnknownSync(featureSchema)(raw);
  } catch {
    return undefined;
  }
}

function bytesFromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new Error('The local helper returned invalid feature data.');

  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

export class BridgeTransport implements Transport {
  readonly kind = 'bridge' as const;
  readonly device: DeviceInfo;
  onClose: (() => void) | undefined;
  private reportListener: ((report: RawReport) => void) | undefined;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stopping = false;

  constructor(private readonly socket: WebSocket, device: { vendorId: number; productId: number; product: string }) {
    this.device = deviceInfo(device.vendorId, device.productId, device.product);
    this.socket.addEventListener('message', (event) => this.receive(event));
    this.socket.addEventListener('close', () => this.closed());
    this.socket.addEventListener('error', () => this.rejectPending(new Error('The local helper WebSocket failed.')));
  }

  private receive(event: MessageEvent): void {
    if (event.data instanceof ArrayBuffer) {
      this.receiveReport(event.data);

      return;
    }

    let text: string;

    try {
      text = Schema.decodeUnknownSync(Schema.String)(event.data);
    } catch {
      return;
    }

    const message = decodeServerMessage(text);

    if (message) this.receiveMessage(message);
  }

  private receiveReport(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);

    if (bytes.length) this.reportListener?.({ t: performance.now(), reportId: bytes[0]!, data: bytes.slice(1) });
  }

  private receiveMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'error':
        this.rejectPending(new Error(message.message));
        break;
      case 'ack':
        this.resolvePending(message.id, message.ok ? undefined : new Error(message.error ?? 'The local helper rejected the output report.'));
        break;
      case 'feature':
        this.receiveFeature(message);
        break;
      default:
        break;
    }
  }

  private receiveFeature(message: FeatureMessage): void {
    let result: Uint8Array | Error;

    try {
      result = message.ok
        ? bytesFromHex(message.hex ?? '')
        : new Error(message.error ?? 'The local helper could not read the feature report.');
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }

    this.resolvePending(message.id, result);
  }

  private resolvePending(id: number, result?: Uint8Array | Error): void {
    const pending = this.pending.get(id);

    if (!pending) return;

    window.clearTimeout(pending.timer);
    this.pending.delete(id);

    if (result instanceof Error) pending.reject(result);
    else pending.resolve(result);
  }

  private rejectPending(error: Error): void {
    for (const [id] of this.pending) this.resolvePending(id, error);
  }

  private closed(): void {
    this.rejectPending(new Error('The local helper disconnected.'));

    if (!this.stopping) this.onClose?.();
  }

  async start(onReport: (report: RawReport) => void): Promise<void> {
    this.reportListener = onReport;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.rejectPending(new Error('The local helper disconnected.'));
    this.socket.close();
  }

  sendOutput(report: Uint8Array): Promise<void> {
    const id = this.nextId++;
    const hex = Array.from(report, (byte) => byte.toString(16).padStart(2, '0')).join('');

    return this.request(id, 1000, () => this.socket.send(JSON.stringify({ type: 'output', id, hex }))).then(() => undefined);
  }

  readFirmware(): Promise<Uint8Array> {
    const id = this.nextId++;

    return this.request(id, 1000, () => this.socket.send(JSON.stringify({ type: 'feature', id, reportId: 32 }))).then((bytes) => {
      if (!bytes) throw new Error('The local helper returned no feature report data.');

      return bytes;
    });
  }

  private request(id: number, timeoutMs: number, send: () => void): Promise<Uint8Array | undefined> {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The local helper did not acknowledge the request in time.'));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      try {
        send();
      } catch (error) {
        window.clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}

export async function connectBridge(url = BRIDGE_URL, timeoutMs = 2000): Promise<BridgeTransport> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    let settled = false;
    let timer: number;

    const finish = (error?: Error, transport?: BridgeTransport) => {
      if (settled) return;

      settled = true;
      window.clearTimeout(timer);
      socket.removeEventListener('message', onMessage);
      socket.removeEventListener('close', onClose);
      socket.removeEventListener('error', onError);

      if (error) {
        socket.close();
        reject(error);
      } else if (transport) {
        resolve(transport);
      }
    };

    const onMessage = (event: MessageEvent) => {
      let text: string;

      try {
        text = Schema.decodeUnknownSync(Schema.String)(event.data);
      } catch {
        finish(new Error('The local helper sent an invalid greeting.'));

        return;
      }

      const message = decodeServerMessage(text);

      if (message?.type === 'error') {
        finish(new Error(message.message));

        return;
      }

      if (message?.type !== 'hello') {
        finish(new Error('The local helper sent an invalid greeting.'));

        return;
      }

      finish(undefined, new BridgeTransport(socket, message.device));
    };

    const onClose = () => finish(new Error('The local helper closed before connecting.'));
    const onError = () => finish(new Error('Could not connect to the local helper.'));
    timer = window.setTimeout(() => finish(new Error('Timed out waiting for the local helper.')), timeoutMs);
    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);
  });
}
