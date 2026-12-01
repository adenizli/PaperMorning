import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4178', trace: 'retain-on-failure' },
  webServer: {
    command: 'npm run dev -- --host localhost --port 4178 --strictPort',
    url: 'http://localhost:4178',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], viewport: { width: 393, height: 852 }, deviceScaleFactor: 1 },
    },
  ],
});
