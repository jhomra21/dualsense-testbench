import { expect, test, type WebSocketRoute } from '@playwright/test';
import { Schema } from 'effect';
import { loadFixture } from './support/mockHid';

const HELLO = { type: 'hello', version: 'test', device: { vendorId: 1356, productId: 3302, product: 'DualSense Wireless Controller' } };
const requestSchema = Schema.Struct({ type: Schema.String, id: Schema.Number, hex: Schema.optional(Schema.String) });
const frameBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));

test('connects through the helper, streams reports and sends light bar output', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'hid', { configurable: true, value: undefined }));
  const fixture = loadFixture('synthetic-healthy');
  const outputs: string[] = [];
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('ws://127.0.0.1:8765/', (ws) => {
    socket = ws;
    ws.send(JSON.stringify(HELLO));
    ws.onMessage((message) => {
      let text: string;

      try {
        text = Schema.decodeUnknownSync(Schema.String)(message);
      } catch {
        return;
      }

      try {
        const request = Schema.decodeUnknownSync(requestSchema)(JSON.parse(text));

        if (request.type === 'output') {
          if (request.hex) outputs.push(request.hex);
          ws.send(JSON.stringify({ type: 'ack', id: request.id, ok: true }));
        } else if (request.type === 'feature') {
          ws.send(JSON.stringify({ type: 'feature', id: request.id, ok: true, hex: '' }));
        }
      } catch {
        /* Ignore unrelated helper messages. */
      }
    });
  });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected through the local helper:');

  for (const report of fixture.reports) socket?.send(Buffer.from(frameBytes(report.hex)));

  const liveFrame = fixture.reports.find((report) => {
    const bytes = frameBytes(report.hex);

    return (bytes[34]! & 0x80) !== 0 && bytes[3] !== 128;
  });

  if (!liveFrame) throw new Error('The healthy fixture has no inactive touch frame with a moved right stick.');

  socket?.send(Buffer.from(frameBytes(liveFrame.hex)));
  await expect(page.getByTestId('report-count')).toHaveText(`${fixture.reports.length + 1} reports`, { timeout: 10_000 });
  await expect(page.getByTestId('live-meta')).not.toContainText('no report stream');
  await expect(page.getByTestId('value-touchpad')).not.toContainText('no touch');
  await expect(page.getByTestId('value-r3')).not.toContainText('x 128 · y 128');
  await page.getByTestId('swatch-ff4f72').click();
  await expect(page.getByTestId('value-lightbar')).toHaveText('#FF4F72');
  await expect.poll(() => outputs.at(-1)?.slice(90, 96)).toBe('ff4f72');
});

test('shows local helper instructions when no helper is running', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'hid', { configurable: true, value: undefined }));
  await page.routeWebSocket('ws://127.0.0.1:8765/', (ws) => ws.close());
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('This browser has no WebHID, so it needs the local helper.');
  await expect(page.getByTestId('status')).toContainText('build\\ninja\\dualsense-cli.exe bridge');
});

test('shows a helper error when no controller is found', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'hid', { configurable: true, value: undefined }));
  await page.routeWebSocket('ws://127.0.0.1:8765/', (ws) => {
    ws.send(JSON.stringify({ type: 'error', message: 'No DualSense found' }));
    ws.close();
  });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('No DualSense found');
});
