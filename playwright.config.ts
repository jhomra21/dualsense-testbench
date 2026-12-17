import { defineConfig, devices } from '@playwright/test';
export default defineConfig({testDir:'./e2e', reporter:'list', use:{baseURL:'http://127.0.0.1:4173', ...devices['Desktop Chrome'], screenshot:'only-on-failure'}, webServer:{command:'bun run dev -- --port 4173', url:'http://127.0.0.1:4173', reuseExistingServer:!process.env.CI, timeout:30_000}, outputDir:'artifacts/playwright'});
