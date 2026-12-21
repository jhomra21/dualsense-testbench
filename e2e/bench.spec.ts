import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Schema } from 'effect';
import { loadFixture, installMockHid, type FixtureFile } from './support/mockHid';

/**
 * Everything here runs against SYNTHETIC data. WebHID is replaced by a test double injected with addInitScript, so these tests prove
 * the app's WebHID code path, parser, diagnostics, output builder, audio detector and report exporters. They say nothing about real hardware.
 */
const OUT = 'test-results';

// SAFETY: the manifest is written by tools/build-wasm.ts with exactly these fields.
const WASM_MANIFEST = JSON.parse(readFileSync('public/core/dualsense-core.manifest.json', 'utf8')) as { sha256: string; bytes: number; version: string };

mkdirSync(`${OUT}/screenshots`, { recursive: true });

mkdirSync(`${OUT}/artifacts`, { recursive: true });

const shot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/screenshots/${name}.png`, fullPage: true });
const IDS = ['signature', 'rest', 'sticks', 'triggers', 'buttons', 'rate', 'battery', 'motion', 'output'] as const;

type Id = (typeof IDS)[number];

async function streamFixture(page: Page, fixture: FixtureFile, opts: { productId?: number } = {}) {
  await installMockHid(page, { frames: fixture.reports, productId: opts.productId });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  const split = fixture.reports.findIndex((r) => r.t >= fixture.phases.buttonsStartMs);
  await page.evaluate((n) => window.__mockHid.play(0, n), split);
  await page.getByTestId('begin-buttons').click();
  await page.evaluate(([from, to]) => window.__mockHid.play(from!, to!), [split, fixture.reports.length]);
  await expect(page.getByTestId('report-count')).toHaveText(`${fixture.reports.length} reports`);
  await page.waitForTimeout(500);
}

async function statuses(page: Page): Promise<Record<Id, string>> {
  const entries = await Promise.all(IDS.map(async (id): Promise<[Id, string]> => [
    id,
    (await page.getByTestId(`check-${id}`).getAttribute('data-status')) ?? 'missing',
  ]));

  const result: Record<Id, string> = {
    signature: 'missing', rest: 'missing', sticks: 'missing', triggers: 'missing', buttons: 'missing',
    rate: 'missing', battery: 'missing', motion: 'missing', output: 'missing',
  };

  for (const [id, status] of entries) result[id] = status;

  return result;
}

/** Every check passes except the one under test; output stays warn because no command was sent. */
function expectOnly(actual: Record<Id, string>, failing: Id | null) {
  const expected: Record<Id, string> = {
    signature: 'pass', rest: 'pass', sticks: 'pass', triggers: 'pass', buttons: 'pass',
    rate: 'pass', battery: 'pass', motion: 'pass', output: 'warn',
  };

  if (failing) expected[failing] = 'fail';
  expect(actual).toEqual(expected);
}

async function saveDownload(page: Page, testId: string, file: string): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
  const path = `${OUT}/artifacts/${file}`;
  await download.saveAs(path);

  return readFileSync(path, 'utf8');
}

test('healthy synthetic stream through mocked WebHID passes; output is only "accepted"; reports export', async ({ page }) => {
  const fixture = loadFixture('synthetic-healthy');
  await streamFixture(page, fixture);
  await expect(page.getByTestId('core-engine')).toHaveAttribute('data-engine', 'shared-cpp-wasm');
  await expect(page.getByTestId('core-engine')).toContainText(`C++ WASM CORE ${WASM_MANIFEST.sha256.slice(0, 8)}`);
  expectOnly(await statuses(page), null);
  const filters = await page.evaluate(() => window.__mockHid.filters);
  expect(filters).toEqual([{ vendorId: 0x054c, productId: 0x0ce6 }, { vendorId: 0x054c, productId: 0x0df2 }]);
  await expect(page.getByTestId('device-model')).toContainText('DualSense (0xce6)');
  await expect(page.getByTestId('firmware')).toContainText('FW 0x02240001');
  await expect(page.getByTestId('battery')).toContainText('85% charging');
  await expect(page.getByTestId('overall')).toHaveAttribute('data-overall', 'warn');
  await expect(page.getByTestId('step-cross')).toHaveAttribute('data-status', 'pass');
  await shot(page, 'healthy-before-output');

  await expect(page.getByTestId('output-status')).toContainText('No command sent yet');
  await page.getByTestId('send-output').click();
  await expect(page.getByTestId('output-status')).toContainText('Command accepted by webhid');
  await expect(page.getByTestId('output-status')).toContainText('NOT verified');
  const sent = await page.evaluate(() => window.__mockHid.sent);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.reportId).toBe(2);
  expect(sent[0]!.length).toBe(47);
  expect(sent[0]!.bytes[0]! & 0x0c).toBe(0x0c); // both trigger-effect valid flags
  await page.waitForTimeout(400);
  expect((await statuses(page)).output).toBe('pass');
  await expect(page.getByTestId('check-output')).not.toContainText(/verified(?!\.)/i);
  await shot(page, 'healthy-after-output');

  const report = JSON.parse(await saveDownload(page, 'export-json', 'healthy-report.json'));
  expect(report.protocolStatus).toBe('provisional');
  expect(report.core).toEqual({ engine: 'shared-cpp-wasm', version: WASM_MANIFEST.version, sha256: WASM_MANIFEST.sha256, bytes: WASM_MANIFEST.bytes, fallbackReason: null });
  expect(report.overall).toBe('pass');
  expect(report.diagnostics.map((c: { id: string; status: string }) => `${c.id}:${c.status}`)).toEqual(IDS.map((id) => `${id}:pass`));
  expect(report.device.model).toBe('DualSense');
  expect(report.firmware.firmwareVersion).toBe('0x02240001');
  expect(report.outputs[0].result).toBe('accepted');
  expect(report.capture.parsedReports).toBe(fixture.reports.length);
  expect(report.disclaimers.join(' ')).toMatch(/cannot prove it is genuine hardware/);
  const rate = report.diagnostics.find((c: { id: string }) => c.id === 'rate');
  expect(rate.measured).toMatchObject({ sequenceGaps: 0 });
  expect(rate.measured.p99Ms).toBeLessThanOrEqual(25);
  const html = await saveDownload(page, 'export-html', 'healthy-report.html');
  expect(html).toContain('Provisional protocol');
  expect(html).toContain('PASS');

  const capture = JSON.parse(await saveDownload(page, 'export-capture', 'healthy-capture.json'));
  expect(capture.reports).toHaveLength(fixture.reports.length);
  const t0 = fixture.reports[0]!.t;

  for (const i of [0, 1, 500, 1000, fixture.reports.length - 1]) {
    expect(capture.reports[i].hex).toBe(fixture.reports[i]!.hex);
    expect(capture.reports[i].t).toBeCloseTo(fixture.reports[i]!.t - t0, 2);
  }
});

test('a missing wasm core falls back to TypeScript with the reason recorded, and every check still agrees', async ({ page }) => {
  await page.route('**/core/dualsense-core.wasm', (route) => route.abort());
  await streamFixture(page, loadFixture('synthetic-healthy'));
  await expect(page.getByTestId('core-engine')).toHaveAttribute('data-engine', 'typescript-fallback');
  await expect(page.getByTestId('core-engine')).toContainText('TYPESCRIPT FALLBACK');
  expectOnly(await statuses(page), null);
  const report = JSON.parse(await saveDownload(page, 'export-json', 'fallback-missing-report.json'));
  expect(report.core).toMatchObject({ engine: 'typescript-fallback', sha256: null, bytes: null });
  expect(report.core.fallbackReason).toBeTruthy();
});

test('a wasm core that does not match its manifest SHA-256 is rejected', async ({ page }) => {
  const tampered = readFileSync('public/core/dualsense-core.wasm');
  tampered[tampered.length - 1] ^= 0xff;
  await page.route('**/core/dualsense-core.wasm', (route) => route.fulfill({ body: tampered, contentType: 'application/wasm' }));
  await streamFixture(page, loadFixture('synthetic-healthy'));
  await expect(page.getByTestId('core-engine')).toHaveAttribute('data-engine', 'typescript-fallback');
  expectOnly(await statuses(page), null);
  const report = JSON.parse(await saveDownload(page, 'export-json', 'fallback-tampered-report.json'));
  expect(report.core.fallbackReason).toContain('does not match its manifest');
});

test('stick drift fails only the rest check (DualSense Edge product id)', async ({ page }) => {
  await streamFixture(page, loadFixture('synthetic-stick-drift'), { productId: 0x0df2 });
  expectOnly(await statuses(page), 'rest');
  await expect(page.getByTestId('device-model')).toContainText('DualSense Edge');
  await expect(page.getByTestId('check-rest')).toContainText('Rest offset');
  await shot(page, 'drift-fail');
});

test('dropped reports fail only the rate/sequence check', async ({ page }) => {
  await streamFixture(page, loadFixture('synthetic-dropped-reports'));
  expectOnly(await statuses(page), 'rate');
  await expect(page.getByTestId('check-rate')).toContainText('missing by sequence counter');
  await shot(page, 'dropped-fail');
});

test('dead button fails only the guided button sequence, naming Cross', async ({ page }) => {
  await streamFixture(page, loadFixture('synthetic-dead-button'));
  expectOnly(await statuses(page), 'buttons');
  await expect(page.getByTestId('step-cross')).toHaveAttribute('data-status', 'fail');
  await expect(page.getByTestId('check-buttons')).toContainText('Cross');
  await expect(page.getByTestId('step-circle')).toHaveAttribute('data-status', 'pass');
  await shot(page, 'dead-button-fail');
});

test('Bluetooth-format reports are rejected with a USB cable hint', async ({ page }) => {
  const frames = Array.from({ length: 60 }, (_, i) => ({ t: i * 8, hex: `31${'00'.repeat(77)}` }));
  await installMockHid(page, { frames });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  await page.evaluate((n) => window.__mockHid.play(0, n), frames.length);
  await expect(page.getByTestId('signature-alert')).toContainText('USB cable');
  await page.waitForTimeout(400);
  await expect(page.getByTestId('check-signature')).toHaveAttribute('data-status', 'fail');
  await expect(page.getByTestId('report-count')).toHaveText('0 reports');
  await shot(page, 'bluetooth-signature');
});

test('a rejected output write is reported as rejected, never as verified', async ({ page }) => {
  const fixture = loadFixture('synthetic-healthy');
  await installMockHid(page, { frames: fixture.reports.slice(0, 100), failSend: true });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  await page.getByTestId('send-output').click();
  await expect(page.getByTestId('output-status')).toContainText('Command rejected');
  await page.waitForTimeout(400);
  await expect(page.getByTestId('check-output')).toHaveAttribute('data-status', 'fail');
});

test('fake-transport replay and capture import use the same pipeline and preserve timestamps', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('send-output')).toBeDisabled();
  await page.getByTestId('replay-synthetic-dead-button').click();
  await expect(page.getByTestId('source-kind')).toHaveText('fixture · synthetic');
  await expect(page.getByTestId('check-buttons')).toHaveAttribute('data-status', 'fail');
  const exported = await saveDownload(page, 'export-capture', 'replayed-capture.json');
  const original = loadFixture('synthetic-dead-button');

  const captureSchema = Schema.Struct({
    synthetic: Schema.Boolean,
    reports: Schema.Array(Schema.Struct({ t: Schema.Number, hex: Schema.String })),
    phases: Schema.Struct({ buttonsStartMs: Schema.Number }),
  });

  const capture = Schema.decodeUnknownSync(captureSchema)(JSON.parse(exported));
  expect(capture.synthetic).toBe(true);
  expect(capture.phases.buttonsStartMs).toBe(original.phases.buttonsStartMs);
  expect(capture.reports.map((r) => r.hex)).toEqual(original.reports.map((r) => r.hex));

  await page.goto('/');
  await page.getByTestId('import-capture').setInputFiles(`${OUT}/artifacts/replayed-capture.json`);
  await expect(page.getByTestId('report-count')).toHaveText(`${original.reports.length} reports`);
  await page.waitForTimeout(400);
  expectOnly(await statuses(page), 'buttons');
  await shot(page, 'imported-capture');

  writeFileSync(`${OUT}/artifacts/bad.json`, '{"format":"other"}');
  await page.getByTestId('import-capture').setInputFiles(`${OUT}/artifacts/bad.json`);
  await expect(page.getByTestId('status')).toContainText('Import failed');
});

test('audio detector: generated healthy, silent-band and noisy inputs', async ({ page }) => {
  await page.goto('/');
  const tones = [250, 500, 1000, 2000, 4000];
  await page.getByTestId('run-sweep').click();
  await expect(page.getByTestId('audio-results')).toHaveAttribute('data-overall', 'pass');

  for (const hz of tones) await expect(page.getByTestId(`tone-${hz}`)).toHaveAttribute('data-status', 'pass');
  await expect(page.getByTestId('audio-results')).toContainText('Generated samples');
  await shot(page, 'audio-generated-healthy');

  await page.getByTestId('audio-variant').selectOption('dead-2khz');
  await page.getByTestId('run-sweep').click();
  await expect(page.getByTestId('audio-results')).toHaveAttribute('data-overall', 'fail');

  for (const hz of tones) await expect(page.getByTestId(`tone-${hz}`)).toHaveAttribute('data-status', hz === 2000 ? 'fail' : 'pass');

  await page.getByTestId('audio-variant').selectOption('noisy');
  await page.getByTestId('run-sweep').click();
  await expect(page.getByTestId('audio-results')).toHaveAttribute('data-overall', 'fail');
  await shot(page, 'audio-generated-noisy');
  const report = JSON.parse(await saveDownload(page, 'export-json', 'audio-report.json'));
  expect(report.audio.source).toBe('generated');
  expect(report.audio.tones.map((t: { hz: number }) => t.hz)).toEqual(tones);
});

test('audio devices: enumeration, mic access and a real getUserMedia recording (Chromium fake device)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('audio-source').selectOption('device');
  await page.getByTestId('grant-mic').click();
  await expect(page.getByTestId('audio-message')).toContainText('Microphone access granted');
  await expect(page.getByTestId('audio-support')).toContainText('getUserMedia yes');
  await expect(page.getByTestId('audio-input').locator('option')).not.toHaveCount(1);
  // The chosen device must stay shown after the option list is rebuilt, or the page plays to one device while showing another.
  const chosen = await page.getByTestId('audio-input').locator('option').nth(1).getAttribute('value');
  await page.getByTestId('audio-input').selectOption(chosen!);
  await page.getByTestId('grant-mic').click();
  await expect(page.getByTestId('audio-message')).toContainText('Device list refreshed');
  await expect(page.getByTestId('audio-input')).toHaveValue(chosen!);
  await page.getByTestId('run-sweep').click();
  await expect(page.getByTestId('audio-results')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('audio-results')).toContainText('Device recording');
  const rows = await page.locator('[data-testid^="tone-"]').evaluateAll((els) => els.map((e) => ({ hz: e.getAttribute('data-testid'), status: e.getAttribute('data-status'), text: e.textContent })));
  expect(rows).toHaveLength(5);
  writeFileSync(`${OUT}/artifacts/audio-device-fake-mic.json`, JSON.stringify({ note: 'Chromium fake capture device; pass/fail here is meaningless for hardware.', rows }, null, 2));
  await shot(page, 'audio-device-fake-mic');
});

test('drawing controls: light bar, player LEDs, rumble and a page-only button mapping send the expected bytes', async ({ page }) => {
  const fixture = loadFixture('synthetic-healthy');
  await installMockHid(page, { frames: fixture.reports });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  const lastSent = async () => (await page.evaluate(() => window.__mockHid.sent)).at(-1)!.bytes;

  // The light bar is the default selection; its callout shows the current color.
  await expect(page.getByTestId('callout-lightbar')).toHaveClass(/selected/);
  await page.getByTestId('swatch-ff4f72').click();
  await expect(page.getByTestId('value-lightbar')).toHaveText('#FF4F72');
  await expect.poll(async () => (await lastSent()).slice(44, 47)).toEqual([0xff, 0x4f, 0x72]);

  await page.getByTestId('visual-player-leds').press('Enter');
  await expect(page.getByTestId('inspector')).toContainText('Player LEDs');
  await page.getByTestId('player-toggle-0').click();
  await expect(page.getByTestId('player-toggle-0')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await lastSent())[43]).toBe(0b00101);

  await page.getByTestId('callout-rumble').locator('.callout-label').click();
  await page.getByTestId('rumble-pulse').click();
  await expect.poll(async () => (await page.evaluate(() => window.__mockHid.sent)).some((s) => s.bytes[3] === 200 && s.bytes[2] === 150)).toBe(true);
  await expect.poll(async () => (await lastSent()).slice(2, 4)).toEqual([0, 0]);

  await page.getByTestId('visual-cross').press('Enter');
  await expect(page.getByTestId('callout-triangle')).toHaveClass(/selected/);
  await page.getByTestId('mapping-action').selectOption('next-color');
  await expect(page.getByTestId('mapping-list')).toContainText('Cross');
  await page.evaluate((n) => window.__mockHid.play(0, n), fixture.reports.length);
  await expect(page.getByTestId('value-lightbar')).not.toHaveText('#FF4F72');
  await expect(page.getByTestId('visual-cross')).toHaveAttribute('data-pressed', 'false');
  await shot(page, 'drawing-controls');

  await page.reload();
  await page.getByTestId('visual-cross').press('Enter');
  await expect(page.getByTestId('mapping-action')).toHaveValue('next-color');
  await page.getByTestId('mapping-reset').click();
  await expect(page.getByTestId('mapping-list')).toHaveCount(0);
});

test('audio: controller routing bytes, jack status, test tone and mic meter (Chromium fake devices)', async ({ page }) => {
  const fixture = loadFixture('synthetic-healthy');
  // Byte 54 is the second status byte: headphones (bit 0), microphone (bit 1) and mic muted (bit 2).
  const frames = fixture.reports.slice(0, 60).map((frame) => ({ t: frame.t, hex: `${frame.hex.slice(0, 108)}07${frame.hex.slice(110)}` }));
  await installMockHid(page, { frames });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  await page.evaluate((n) => window.__mockHid.play(0, n), frames.length);
  const lastSent = async () => (await page.evaluate(() => window.__mockHid.sent)).at(-1)?.bytes ?? [];

  await page.getByTestId('visual-speaker').press('Enter');
  await expect(page.getByTestId('jack-status')).toHaveText('Jack: headphones and microphone plugged in. Mic muted.');
  expect(await page.evaluate(() => window.__mockHid.sent.length)).toBe(0);

  // Indexes below are report offsets minus one: WebHID sends the report ID separately.
  await page.getByTestId('route-speaker').click();
  await expect.poll(async () => { const b = await lastSent();

 return [b[0]! & 0xa0, b[7], b[5], b[1]! & 0x80, b[37]]; }).toEqual([0xa0, 0x30, 0x64, 0x80, 2]);

  await page.getByTestId('speaker-volume').fill('80');
  await expect.poll(async () => (await lastSent())[5]).toBe(80);
  await page.getByTestId('mic-gain-enable').check();
  await expect.poll(async () => { const b = await lastSent();

 return [b[0]! & 0x40, b[6]]; }).toEqual([0x40, 0x40]);

  await page.getByTestId('route-headphones').click();
  await expect.poll(async () => (await lastSent())[7]).toBe(0);
  await page.getByTestId('audio-release').click();
  await expect.poll(async () => { const b = await lastSent();

 return [b[0]! & 0xe0, b[1]! & 0x80]; }).toEqual([0, 0]);

  await page.getByTestId('play-tone').click();
  await expect(page.getByTestId('test-tone-status')).toContainText('Played 1000 Hz on both channels', { timeout: 10_000 });

  await page.getByTestId('grant-mic').click();
  await page.getByTestId('mic-listen').click();
  await expect(page.getByTestId('mic-status')).toContainText('Listening to');
  // Chromium's fake microphone beeps about once a second and is silent in between, so check the held peak.
  await expect.poll(async () => Number(await page.getByTestId('mic-level').getAttribute('data-peak')), { timeout: 10_000 }).toBeGreaterThan(-20);
  await page.getByTestId('mic-record').click();
  await expect(page.getByTestId('mic-status')).toContainText('Recorded 3 s', { timeout: 10_000 });
  await expect(page.getByTestId('mic-playback')).toBeEnabled();
  await shot(page, 'audio-bench');
  await page.getByTestId('mic-listen').click();
  await expect(page.getByTestId('mic-listen')).toHaveText('Start listening');

  // A device sweep routes the controller to its speaker with full mic gain before it plays, even after the route was released.
  await page.getByTestId('audio-source').selectOption('device');
  await page.getByTestId('run-sweep').click();
  await expect(page.getByTestId('audio-message')).toContainText('Routed the controller to its speaker', { timeout: 20_000 });
  await expect.poll(async () => { const b = await lastSent();

 return [b[0]! & 0xe0, b[7], b[5], b[6]]; }).toEqual([0xe0, 0x30, 0x64, 0x40]);
});

test('3D model: loads, and clicking a part on the canvas selects it', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('controller-figure')).toHaveAttribute('data-model', 'ready', { timeout: 30_000 });
  // Leader dots follow the projected 3D anchors, so their centres are on-screen points of the model.
  const dot = await page.getByTestId('anchor-r3').boundingBox();

  if (!dot) throw new Error('The right stick anchor has no box.');
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2 + 6);
  await expect(page.getByTestId('inspector')).toContainText('R3');
  await expect(page.getByTestId('callout-r3')).toHaveClass(/selected/);
  await shot(page, 'model-3d');
});

test('3D model: nothing shows while the model loads, so the photo never flashes before it', async ({ page }) => {
  await page.route('**/models/dualsense.glb', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await page.goto('/');
  const figure = page.getByTestId('controller-figure');
  await expect(figure).toHaveAttribute('data-model', 'loading');
  await expect(page.locator('.drawing .photo')).toHaveCSS('opacity', '0');
  await expect(page.locator('.drawing .overlay')).toHaveCSS('opacity', '0');
  await shot(page, 'model-loading');
  await expect(figure).toHaveAttribute('data-model', 'ready', { timeout: 30_000 });
  await expect(page.locator('.model-canvas')).toHaveCSS('opacity', '1');
  await expect(page.locator('.drawing .photo')).toHaveCount(0);
});

test('built application renders and saves a full-page review screenshot', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'DualSense Test Bench' })).toBeVisible();
  await expect(page.getByTestId('connect')).toBeVisible();
  await expect(page.getByTestId('audio-panel')).toBeVisible();
  await mkdirSync('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/ui.png', fullPage: true });
});
