/**
 * Environment for the stake simulation: a disposable copy of the whole hub
 * (Postgres database, Redis, API, worker, web) on its own ports, with every
 * outside service answered by the local stand-ins in outside-world.ts.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDisposableDatabase } from '../mock-ward/env';

const here = path.dirname(fileURLToPath(import.meta.url));
export const simRoot = here;
export const repoRoot = path.resolve(here, '../../..');
export const runDir = process.env.SIM_RUN_DIR ?? path.join(here, '.run');
export const clockFile = path.join(runDir, 'clock');

export const WEB_PORT = 3200;
export const API_PORT = 3201;
export const WORKER_PORT = 3202;
export const OUTSIDE_PORT = 3299;
export const SMTP_PORT = 2526;
export const webUrl = `http://localhost:${WEB_PORT}`;
export const apiUrl = `http://localhost:${API_PORT}`;
export const outsideUrl = `http://127.0.0.1:${OUTSIDE_PORT}`;

/** The only account that exists before the simulation starts. */
export const OPERATOR = {
  username: 'sim.superadmin',
  password: 'Fictional-Operator-42',
  displayName: 'Fictional Platform Operator',
};

export function simEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SIM_RUN_DIR: runDir,
    // The hosted site runs its servers in UTC.
    TZ: 'UTC',
    NODE_ENV: 'development',
    APP_NAME: 'Ward Communications Hub',
    WARD_TIME_ZONE: 'America/Denver',
    API_HOST: '127.0.0.1',
    API_PORT: String(API_PORT),
    API_URL: apiUrl,
    WEB_PORT: String(WEB_PORT),
    WEB_URL: webUrl,
    NUXT_PUBLIC_API_BASE_URL: apiUrl,
    WORKER_HEALTH_PORT: String(WORKER_PORT),
    // Short, so a jump of the clock is picked up at once.
    SCHEDULE_POLL_INTERVAL_MS: '1000',
    CORS_ALLOWED_ORIGINS: webUrl,
    DATABASE_URL:
      process.env.SIM_DATABASE_URL ??
      'postgresql://ward_comms:ward_comms_dev_password@localhost:5432/ward_comms_stake_sim_e2e',
    REDIS_URL: process.env.SIM_REDIS_URL ?? 'redis://localhost:6379/8',
    SESSION_SECRET: 'sim-only-session-secret-not-for-production-000',
    REFRESH_TOKEN_SECRET: 'sim-only-refresh-secret-not-for-production-000',
    WARD_CODE_PEPPER: 'sim-only-ward-code-pepper-not-for-production',
    PROVIDER_CREDENTIALS_ENCRYPTION_KEY: 'sim-only-provider-credentials-key!!',
    // "live" runs the real sending code; no-outside-calls.mjs answers it locally.
    PROVIDER_MODE: 'live',
    SYSTEM_EMAIL_MODE: 'live',
    SYSTEM_EMAIL_PROVIDER: 'smtp',
    SYSTEM_EMAIL_FROM: 'noreply@wardcomms.example.test',
    SYSTEM_EMAIL_SMTP_HOST: '127.0.0.1',
    SYSTEM_EMAIL_SMTP_PORT: String(SMTP_PORT),
    SYSTEM_EMAIL_SMTP_USER: 'fictional-mail-user',
    SYSTEM_EMAIL_SMTP_PASS: 'fictional-mail-pass',
    SYSTEM_EMAIL_SMTP_SECURE: 'false',
    AI_IMAGE_MODE: 'live',
    OPENAI_API_KEY: 'fictional-image-key',
    FACEBOOK_APP_ID: 'fictional-app',
    FACEBOOK_APP_SECRET: 'fictional-app-secret',
    BOOTSTRAP_ADMIN_USERNAME: OPERATOR.username,
    BOOTSTRAP_ADMIN_PASSWORD: OPERATOR.password,
    BOOTSTRAP_ADMIN_DISPLAY_NAME: OPERATOR.displayName,
    BOOTSTRAP_WARD_CODE: 'SIM-HUB-0000',
    BOOTSTRAP_WARD_NAME: 'Fictional Platform Hub',
    NUXT_TELEMETRY_DISABLED: '1',
    NO_PROXY: '*',
  };
  assertDisposableDatabase(env.DATABASE_URL);
  return env;
}

/** Runs a process on the simulated clock (libfaketime re-reads the clock file on every call). */
export function onSimClock(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    LD_PRELOAD:
      process.env.SIM_LIBFAKETIME ?? '/usr/lib/x86_64-linux-gnu/faketime/libfaketimeMT.so.1',
    FAKETIME_TIMESTAMP_FILE: clockFile,
    FAKETIME_NO_CACHE: '1',
    FAKETIME_DONT_FAKE_MONOTONIC: '1',
    DONT_FAKE_MONOTONIC: '1',
  };
}
