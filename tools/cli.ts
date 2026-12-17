/**
 * Headless runner using the SAME parser, diagnostics and report builder as the browser app.
 *
 *   bun run cli -- --list                         list matching HID devices (needs node-hid)
 *   bun run cli -- --device [--seconds 20]        capture from a USB DualSense (needs node-hid + controller)
 *   bun run cli -- --device --send-test           also send one lightbar output report
 *   bun run cli -- --replay public/fixtures/synthetic-healthy.json
 * Options: --out <dir> (default test-results/cli)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { framesToCapture, parseCapture, FakeTransport } from '../src/io/capture';
import { buildReport, renderReportHtml } from '../src/io/report';
import { Session } from '../src/io/session';
import { deviceInfo, type Transport } from '../src/io/transport';
import { HID_FILTERS } from '../src/protocol/constants';
import { buildOutputReport, IDLE_OUTPUT, toHex } from '../src/protocol/output';
import type { RawReport } from '../src/protocol/types';

interface NodeHidDevice { on(event: 'data', cb: (b: Buffer) => void): void; on(event: 'error', cb: (e: Error) => void): void; write(data: number[]): number; close(): void }
interface NodeHidModule { devices(): { vendorId: number; productId: number; path?: string; product?: string }[]; HID: new (path: string) => NodeHidDevice }

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const outDir = value('--out') ?? join('test-results', 'cli');

async function loadNodeHid(): Promise<NodeHidModule> {
  try {
    const name = 'node-hid';
    const mod = (await import(name)) as { default?: NodeHidModule } & NodeHidModule;
    return mod.default ?? mod;
  } catch (error) {
    throw new Error(`node-hid could not be loaded (${error instanceof Error ? error.message : String(error)}). Install it with: bun add --optional node-hid`);
  }
}

function matching(hid: NodeHidModule) {
  return hid.devices().filter((d) => d.path && HID_FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
}

function nodeHidTransport(hid: NodeHidModule): Transport {
  const found = matching(hid)[0];
  if (!found?.path) throw new Error('No DualSense / DualSense Edge found. Connect it with a USB cable (Bluetooth reports are not decoded).');
  let handle: NodeHidDevice | null = null;
  return {
    kind: 'node-hid', device: deviceInfo(found.vendorId, found.productId, found.product ?? 'DualSense'),
    async start(onReport) {
      handle = new hid.HID(found.path!);
      handle.on('data', (buf) => { const b = Uint8Array.from(buf); onReport({ t: performance.now(), reportId: b[0]!, data: b.slice(1) }); });
      handle.on('error', (e) => console.error(`HID error: ${e.message}`));
    },
    async stop() { handle?.close(); handle = null; },
    async sendOutput(report) { if (!handle) throw new Error('Device not open'); handle.write(Array.from(report)); },
    async readFirmware() { return null; },
  };
}

function printAndWrite(session: Session) {
  const diagnostics = session.diagnostics();
  console.log(`\nSource: ${session.meta.source} ${session.meta.name} · ${diagnostics.reportCount} reports · ${Math.round(diagnostics.durationMs)} ms · protocol PROVISIONAL`);
  for (const c of diagnostics.checks) console.log(`  ${c.status.toUpperCase().padEnd(4)}  ${c.label.padEnd(28)} ${c.summary}`);
  console.log(`Overall: ${diagnostics.overall.toUpperCase()}`);
  const report = buildReport(session, diagnostics, null, `bun ${Bun.version} ${process.platform}`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(outDir, 'report.html'), renderReportHtml(report));
  writeFileSync(join(outDir, 'capture.json'), JSON.stringify(framesToCapture(session.frames, { name: session.meta.name || 'cli', description: 'Exported by the CLI.', synthetic: session.meta.synthetic, source: session.meta.source, device: session.meta.device ?? { vendorId: 0, productId: 0, productName: 'unknown' }, phases: { buttonsStartMs: session.buttonsStartMs }, notes: [] })));
  console.log(`Wrote report.json, report.html, capture.json to ${outDir}`);
}

async function main() {
  if (flag('--list')) {
    const hid = await loadNodeHid();
    const all = matching(hid);
    console.log(all.length ? all.map((d) => `0x${d.vendorId.toString(16)}:0x${d.productId.toString(16)} ${d.product ?? ''} ${d.path}`).join('\n') : 'node-hid loaded; no DualSense / DualSense Edge devices present.');
    return;
  }
  const session = new Session();
  const ingest = (r: RawReport) => session.ingest(r);
  const replay = value('--replay');
  if (replay) {
    const capture = parseCapture(readFileSync(replay, 'utf8'));
    session.reset({ source: 'fixture', synthetic: capture.synthetic, name: capture.name, device: deviceInfo(capture.device.vendorId, capture.device.productId, capture.device.productName) }, capture.phases.buttonsStartMs);
    await new FakeTransport(capture).start(ingest);
    printAndWrite(session);
    return;
  }
  if (flag('--device')) {
    const transport = nodeHidTransport(await loadNodeHid());
    const seconds = Number(value('--seconds') ?? 20);
    session.reset({ source: 'node-hid', name: 'cli capture', device: transport.device });
    await transport.start(ingest);
    console.log(`Capturing ${seconds}s from ${transport.device.model}. Rest sticks 1 s, rotate both, press triggers. Button prompts are not run in the CLI.`);
    if (flag('--send-test')) {
      const bytes = buildOutputReport({ ...IDLE_OUTPUT, lightbar: { r: 0, g: 80, b: 255 } });
      try { await transport.sendOutput(bytes); session.recordOutput({ at: performance.now(), transport: 'node-hid', hex: toHex(bytes), result: 'accepted' }); }
      catch (e) { session.recordOutput({ at: performance.now(), transport: 'node-hid', hex: toHex(bytes), result: 'rejected', error: e instanceof Error ? e.message : String(e) }); }
    }
    await new Promise((r) => setTimeout(r, seconds * 1000));
    await transport.stop();
    printAndWrite(session);
    return;
  }
  console.log('Usage: bun run cli -- --list | --device [--seconds N] [--send-test] | --replay <capture.json> [--out dir]');
  process.exitCode = 2;
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
