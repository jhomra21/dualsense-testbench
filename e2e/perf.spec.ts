import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { installMockHid, loadFixture } from './support/mockHid';

/**
 * Real-time load test: a session already holding PREFILL reports (about 13 minutes of live input) keeps receiving reports at
 * 250 Hz, a wired DualSense's rate, for STREAM_MS while the page measures its own frame intervals and main-thread long tasks.
 * WebGL is off so the photo fallback renders: CI runners draw WebGL in software, which would hide the page's own cost.
 * Frame rate alone can look fine while the main thread is nearly saturated, so a CPU profile of the stream also measures how
 * much of the time the main thread was busy. Writes test-results/perf.json; fails when the page cannot keep up.
 */
const STREAM_MS = 20_000;
const WINDOW_MS = 5_000;
const PREFILL = 197_000;
const MAX_BUSY_PCT = 30;

test.use({ launchOptions: { args: ['--disable-3d-apis'] } });

interface Sample { at: number; frameMs: number }

interface PerfProbe { frames: Sample[]; longTasks: { at: number; ms: number }[] }

declare global { interface Window { __perf: PerfProbe } }

test('performance: a 13-minute session keeps up with live 250 Hz reports', async ({ page }) => {
  test.setTimeout(STREAM_MS + 60_000);
  await installMockHid(page, { frames: loadFixture('synthetic-healthy').reports });
  await page.goto('/');
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('status')).toContainText('Connected');
  await page.waitForTimeout(3000);

  await page.evaluate(() => {
    const probe: PerfProbe = { frames: [], longTasks: [] };
    window.__perf = probe;
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) probe.longTasks.push({ at: entry.startTime, ms: entry.duration }); }).observe({ type: 'longtask' });
    let previous = performance.now();
    const loop = (now: number) => { probe.frames.push({ at: now, frameMs: now - previous }); previous = now; requestAnimationFrame(loop); };

    requestAnimationFrame(loop);
  });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  const streaming = page.evaluate(([ms, prefill]) => window.__mockHid.stream(ms!, 250, prefill), [STREAM_MS, PREFILL]);
  await page.waitForFunction(() => window.__mockHid.progress.startedAt > 0, null, { timeout: 60_000, polling: 50 });
  await cdp.send('Profiler.start');
  await streaming;
  const { profile } = await cdp.send('Profiler.stop');
  const idleIds = new Set(profile.nodes.filter((node) => node.callFrame.functionName === '(idle)').map((node) => node.id));
  const samples = profile.samples ?? [];
  const busyPct = Math.round((100 * samples.filter((id) => !idleIds.has(id)).length) / Math.max(samples.length, 1));
  await page.waitForTimeout(500);
  const probe = await page.evaluate(() => window.__perf);
  const { dispatched, startedAt: started } = await page.evaluate(() => window.__mockHid.progress);
  const reports = Number((await page.getByTestId('report-count').textContent())?.split(' ')[0]);
  await expect(page.getByTestId('live-meta')).toContainText(`seq ${(dispatched - 1) & 0xff} ·`);

  const windows = [];

  for (let from = 0; from < STREAM_MS; from += WINDOW_MS) {
    const frames = probe.frames.filter((f) => f.at >= started + from && f.at < started + from + WINDOW_MS).map((f) => f.frameMs).sort((a, b) => a - b);
    const blocked = probe.longTasks.filter((t) => t.at >= started + from && t.at < started + from + WINDOW_MS).reduce((sum, t) => sum + t.ms, 0);
    windows.push({ fromS: from / 1000, fps: Math.round(frames.length / (WINDOW_MS / 1000)), p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0), maxFrameMs: Math.round(frames.at(-1) ?? 0), blockedMs: Math.round(blocked) });
  }

  const model = await page.getByTestId('controller-figure').getAttribute('data-model');
  const result = { streamMs: STREAM_MS, targetHz: 250, prefill: PREFILL, model, dispatched, received: reports, mainThreadBusyPct: busyPct, windows };
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/perf.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));

  expect(model).toBe('photo');
  expect(busyPct, 'main thread busy % while streaming').toBeLessThan(MAX_BUSY_PCT);
  expect(reports).toBe(200_000);

  for (const window of windows) {
    expect(window.fps, `fps from ${window.fromS} s`).toBeGreaterThanOrEqual(50);
    expect(window.blockedMs, `long tasks from ${window.fromS} s`).toBeLessThan(250);
  }
});
