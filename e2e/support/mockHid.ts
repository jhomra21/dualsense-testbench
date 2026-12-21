import { Schema } from 'effect';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

export interface FixtureFile { name: string; synthetic: boolean; phases: { buttonsStartMs: number }; reports: ReadonlyArray<{ t: number; hex: string }> }

const fixtureSchema = Schema.Struct({
  name: Schema.String,
  synthetic: Schema.Boolean,
  phases: Schema.Struct({ buttonsStartMs: Schema.Number }),
  reports: Schema.Array(Schema.Struct({ t: Schema.Number, hex: Schema.String })),
});

export const loadFixture = (name: string): FixtureFile =>
  Schema.decodeUnknownSync(fixtureSchema)(JSON.parse(readFileSync(`public/fixtures/${name}.json`, 'utf8')));

export interface MockOptions { productId?: number; productName?: string; frames: ReadonlyArray<{ t: number; hex: string }>; failSend?: boolean }

interface MockApi { play(from: number, to: number): Promise<void>; stream(durationMs: number, hz: number, prefill?: number): Promise<void>; progress: { dispatched: number; startedAt: number }; sent: { reportId: number; length: number; bytes: number[] }[]; filters: { vendorId: number; productId: number }[]; opened: boolean }

declare global { interface Window { __mockHid: MockApi } }

/**
 * Replaces navigator.hid before the app loads. The app's real WebHID code path (requestDevice, open, 'inputreport'
 * listeners, sendReport, receiveFeatureReport) runs unchanged against this double. Event timestamps come from the fixture so
 * diagnostics see deterministic timing; the bytes are dispatched in bulk rather than in real time.
 */
export async function installMockHid(page: Page, options: MockOptions): Promise<void> {
  await page.addInitScript((opts) => {
    let base: number | null = null;
    const mock: MockApi = { play: async () => {}, stream: async () => {}, progress: { dispatched: 0, startedAt: 0 }, sent: [], filters: [], opened: false };
    const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));

    const device = Object.assign(new EventTarget(), {
      vendorId: 0x054c, productId: opts.productId ?? 0x0ce6, productName: opts.productName ?? 'Mock Wireless Controller (test double)',
      get opened() { return mock.opened; },
      async open() { mock.opened = true; },
      async close() { mock.opened = false; },
      async sendReport(reportId: number, data: BufferSource) {
        if (opts.failSend) throw new DOMException('Failed to write the output report.', 'NetworkError');

        const view = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

        const bytes = Array.from(view);
        mock.sent.push({ reportId, length: bytes.length, bytes });
      },
      async receiveFeatureReport(id: number) {
        const buf = new Uint8Array(63);
        buf.set(Array.from('Mar 12 2024', (c) => c.charCodeAt(0)), 0);
        buf.set(Array.from('10:20:30', (c) => c.charCodeAt(0)), 11);
        new DataView(buf.buffer).setUint32(23, 0x0100_0a02, true);
        new DataView(buf.buffer).setUint32(27, 0x0224_0001, true);
        void id;

        return new DataView(buf.buffer);
      },
    });

    mock.play = async (from: number, to: number) => {
      base ??= performance.now() + 1000;

      for (let i = from; i < Math.min(to, opts.frames.length); i++) {
        const frame = opts.frames[i]!;
        const bytes = hex(frame.hex);
        const event = new Event('inputreport');
        Object.defineProperty(event, 'timeStamp', { value: base + frame.t });
        Object.assign(event, { reportId: bytes[0], data: new DataView(bytes.slice(1).buffer), device });
        device.dispatchEvent(event);

        if (i % 300 === 299) await new Promise((r) => setTimeout(r, 0));
      }
    };

    const send = (index: number, timeStamp: number) => {
      const bytes = hex(opts.frames[index % opts.frames.length]!.hex);
      bytes[7] = index & 0xff;
      const event = new Event('inputreport');
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      Object.assign(event, { reportId: bytes[0], data: new DataView(bytes.slice(1).buffer), device });
      device.dispatchEvent(event);
    };

    // Real-time playback: loops the fixture with live timestamps and a running sequence counter. `prefill` reports are sent at
    // once first, backdated, to stand in for a session that has been connected for a while. A blocked main thread gets the
    // overdue reports in one burst, as WebHID delivers them after a stall.
    mock.stream = async (durationMs: number, hz: number, prefill = 0) => {
      const backdated = performance.now() - (prefill * 1000) / hz;

      for (let index = 0; index < prefill; index++) {
        send(index, backdated + (index * 1000) / hz);

        if (index % 2000 === 1999) await new Promise((resolve) => setTimeout(resolve, 0));
      }

      await new Promise((resolve) => setTimeout(resolve, 1000));
      const start = performance.now();
      mock.progress.startedAt = start;
      let sent = 0;

      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const now = performance.now();
          const due = Math.floor((Math.min(now, start + durationMs) - start) * hz / 1000);

          for (; sent < due; sent++) send(prefill + sent, start + (sent * 1000) / hz);

          mock.progress.dispatched = prefill + sent;

          if (now >= start + durationMs) { clearInterval(timer); resolve(); }
        }, 4);
      });
    };

    Object.defineProperty(navigator, 'hid', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        async getDevices() { return [device]; },
        async requestDevice(o: { filters: { vendorId: number; productId: number }[] }) { mock.filters = o.filters;

 return [device]; },
      }),
    });
    window.__mockHid = mock;
  }, options);
}
