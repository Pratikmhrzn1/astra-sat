import { generateKeyPairSync } from 'node:crypto';
import { defineConfig } from 'vitest/config';

/**
 * Tests run against a real Postgres database whose name must end in `_test` (checked in test/global-setup.ts):
 * every table is emptied between tests. `docker compose -f ../docker-compose.dev.yml up -d` starts it on port 5445.
 *
 * These values are written into process.env here, before any test or setup file loads `core/config/env`, and they
 * win over backend/.env (dotenv never overrides a variable that is already set).
 */
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://sat:sat@localhost:5445/sat_test',
  JWT_SECRET: 'test-access-secret-0123456789abcdef0123456789',
  FRONTEND_URL: 'http://localhost:5176',
  // The launch key pair: tests play the part of astra-meta and sign with the private half
  META_PUBLIC_KEY: publicKey,
  TEST_META_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  META_SERVICE_KEY: 'test-service-key-0123456789abcdef',
  IMPORT_API_KEY: 'test-import-key-0123456789abcdef',
  UPLOAD_DIR: '/tmp/astra-sat-test-uploads',
  // Empty means "unset": no AI is ever called unless a test switches it on
  OPENROUTER_API_KEY: '',
  AI_MODEL_FEEDBACK: '',
  AI_MODEL_NARRATIVE: '',
  PUBLIC_BASE_URL: '',
});

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup.ts'],
    // One database, so test files take turns rather than truncating each other's rows.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
