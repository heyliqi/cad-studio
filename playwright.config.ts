import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: {
    timeout: 25_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:18190',
    viewport: { width: 1920, height: 1080 },
    launchOptions: {
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  webServer: {
    command:
      'rm -rf .temp/e2e-data && mkdir -p .temp/e2e-data && go -C apps/api build -o ../../.temp/cad-studio-e2e-server ./cmd/server && CAD_STUDIO_ADDR=127.0.0.1:18190 CAD_STUDIO_DATA_DIR=.temp/e2e-data CAD_STUDIO_WEB_DIR=apps/web/dist CAD_STUDIO_FIXTURES_DIR=tests/fixtures ./.temp/cad-studio-e2e-server',
    cwd: __dirname,
    url: 'http://127.0.0.1:18190/api/v1/health',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
