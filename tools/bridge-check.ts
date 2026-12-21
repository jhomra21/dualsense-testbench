/**
 * Connects to a running `dualsense-cli bridge`, counts input frames for a few seconds, then reads
 * firmware feature 0x20. It never sends an output report.
 *
 *   bun tools/bridge-check.ts [--port 8765] [--seconds 3]
 *
 * Exit 0 when frames arrived and the feature report was read; non-zero otherwise.
 */
import { FIRMWARE_FEATURE, USB_INPUT } from '../src/protocol/constants';
import { decodeFirmware } from '../src/protocol/firmware';
import { fromHex } from '../src/protocol/output';

interface Message { type: string; ok?: boolean; hex?: string; error?: string; message?: string; version?: string }

interface Link { ws: WebSocket; texts: Message[]; frames: Uint8Array[] }

const args = process.argv.slice(2);

function option(name: string, fallback: number): number {
  const index = args.indexOf(name);
  const value = index >= 0 ? Number(args[index + 1]) : fallback;

  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);

  return value;
}

const port = option('--port', 8765);
const seconds = option('--seconds', 3);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function connect(): Promise<Link> {
  return new Promise((resolve, reject) => {
    const link: Link = { ws: new WebSocket(`ws://127.0.0.1:${port}/`), texts: [], frames: [] };

    link.ws.binaryType = 'arraybuffer';
    link.ws.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) link.frames.push(new Uint8Array(event.data));
      else link.texts.push(JSON.parse(String(event.data)));
    });
    link.ws.addEventListener('open', () => resolve(link), { once: true });
    link.ws.addEventListener('error', () => reject(new Error(`cannot connect to ws://127.0.0.1:${port}/ (is \`dualsense-cli bridge\` running?)`)), { once: true });
  });
}

async function nextText(link: Link, type: string): Promise<Message> {
  for (let waited = 0; waited < 3000; waited += 10) {
    const index = link.texts.findIndex((message) => message.type === type || message.type === 'error');

    if (index >= 0) return link.texts.splice(index, 1)[0]!;

    await sleep(10);
  }

  throw new Error(`no ${type} message within 3 s`);
}

function sequenceGaps(frames: Uint8Array[]): number {
  let gaps = 0;

  for (let i = 1; i < frames.length; i += 1) {
    if (frames[i]![USB_INPUT.seq] !== ((frames[i - 1]![USB_INPUT.seq]! + 1) & 0xff)) gaps += 1;
  }

  return gaps;
}

async function readFeature(link: Link): Promise<number> {
  link.ws.send(JSON.stringify({ type: 'feature', id: 1, reportId: FIRMWARE_FEATURE.reportId }));

  const reply = await nextText(link, 'feature');

  if (!reply.ok || reply.hex === undefined) throw new Error(`feature 0x20 failed: ${reply.error ?? reply.message ?? 'unknown error'}`);

  const payload = fromHex(reply.hex);

  console.log(`feature 0x20: ${payload.length} bytes (payload without report ID)`);
  console.log(`firmware decode: ${JSON.stringify(decodeFirmware(payload))}`);

  return payload.length;
}

async function main(): Promise<number> {
  const link = await connect();
  const hello = await nextText(link, 'hello');

  if (hello.type !== 'hello') throw new Error(`bridge said: ${hello.message ?? JSON.stringify(hello)}`);

  console.log(`hello: ${JSON.stringify(hello)}`);
  link.frames.length = 0;
  await sleep(seconds * 1000);

  const frames = link.frames.splice(0);
  const wrongId = frames.filter((frame) => frame[0] !== USB_INPUT.reportId || frame.length !== USB_INPUT.length).length;

  console.log(`input: ${frames.length} frames in ${seconds} s = ${(frames.length / seconds).toFixed(1)} Hz, ${sequenceGaps(frames)} sequence gaps, ${wrongId} unexpected frames`);
  await readFeature(link);
  link.ws.close();

  return frames.length > 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (error: Error) => {
  console.error(`bridge-check failed: ${error.message}`);
  process.exit(1);
});
