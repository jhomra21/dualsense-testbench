import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('synthetic healthy fixture passes and reports export', async ({page}) => {
  await page.goto('/');
  await page.getByTestId('fixture-healthy').click();
  await expect(page.getByText('ALL CHECKS PASS')).toBeVisible();
  for(const label of ['Stick drift','Button activity','Stick range','Trigger response','Battery reading','Output report'])
    await expect(page.locator('.check-row').filter({hasText:label})).toContainText('PASS');
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export JSON'}).click();
  const file=await download;
  expect(file.suggestedFilename()).toBe('dualsense-test-report.json');
  await file.saveAs('artifacts/dualsense-test-report.json');
  const report=JSON.parse(await readFile('artifacts/dualsense-test-report.json','utf8')) as {checks:{passed:boolean}[];outputReport:number[]};
  expect(report.checks.every(check=>check.passed)).toBe(true);
  expect(report.outputReport).toHaveLength(48);
  await page.screenshot({path:'artifacts/bench-healthy.png',fullPage:true});
});

test('drift, dropped reports and dead buttons fail their diagnostics', async ({page}) => {
  await page.goto('/');
  for(const [fixture,label] of [['drift','Stick drift'],['dropped','Report rate'],['dead-button','Button activity']]) {
    await page.getByTestId(`fixture-${fixture}`).click();
    await expect(page.locator('.check-row').filter({hasText:label})).toContainText('FAIL');
  }
});

test('generated audio sweep and standalone report are usable', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button',{name:'Run sweep'}).click();
  await expect(page.getByText('180 Hz')).toBeVisible();
  await page.getByRole('button',{name:'Start recording'}).click();
  await page.getByTestId('fixture-healthy').click();
  await page.getByRole('button',{name:'Stop recording'}).click();
  await expect(page.getByRole('button',{name:'Replay capture (1)'})).toBeVisible();
  await page.getByRole('button',{name:'Replay capture (1)'}).click();
  await expect(page.getByText('Replay',{exact:true})).toBeVisible();
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Standalone HTML'}).click();
  const file=await download;
  expect(file.suggestedFilename()).toBe('dualsense-test-report.html');
  await file.saveAs('artifacts/dualsense-test-report.html');
  expect(await readFile('artifacts/dualsense-test-report.html','utf8')).toContain('provisional');
});
