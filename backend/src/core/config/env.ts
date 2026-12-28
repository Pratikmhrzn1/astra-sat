import 'dotenv/config';
import path from 'path';
import { z } from 'zod';

/**
 * The single place environment variables are read.
 *
 * Nothing else in the codebase may touch `process.env`: import `settings` from here instead. Every variable is
 * validated once, at boot, so a misconfigured deployment fails immediately with a readable message.
 */

/** Treats an empty string as "not set": `FOO=` in a .env file means absent. */
const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const booleanish = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(4200),

  // ── Required ────────────────────────────────────────────────────────────────
  DATABASE_URL: z.string().min(1, 'required: the Postgres connection string'),
  JWT_SECRET: z.string().min(32, 'required: at least 32 characters, signs the 15-minute access tokens'),

  // ── HTTP ────────────────────────────────────────────────────────────────────
  // One origin, or several separated by commas. Credentials are always enabled, so `*` is not accepted.
  FRONTEND_URL: z.string().trim().min(1).default('http://localhost:5176'),
  // Absolute base used to turn stored /uploads/... paths into full URLs. Unset: paths are returned as stored.
  PUBLIC_BASE_URL: optionalString,
  COOKIE_SECURE: booleanish.optional(),
  UPLOAD_DIR: optionalString,

  // ── Astra (astra-meta): students open SAT from there ───────────────────────
  // The page students sign in on, and where this API asks about a student
  META_URL: z.string().trim().url().default('http://localhost:5190'),
  // The public half of meta's launch key (line breaks may be written as \n)
  META_PUBLIC_KEY: optionalString,
  // Must equal SAT_SERVICE_KEY in meta's .env
  META_SERVICE_KEY: optionalString,
  // Where to send errors (a GlitchTip address) and where to say "the charge reporter is alive" (an Uptime Kuma push
  // address), both from astra-monitor. Empty: nothing is sent.
  SENTRY_DSN: optionalString,
  HEARTBEAT_URL: optionalString,
  // Minutes SAT keeps working when meta cannot be reached
  META_GRACE_MINUTES: z.coerce.number().int().min(0).default(60),
  // How many proxies stand in front of this API: 1 for the web container alone, 2 with another (Caddy) before it.
  // Too low and every student seems to come from one address; too high and a student can fake theirs.
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),

  // Lets the team load questions from astra-editor (npm run import). Empty: the import endpoint is off.
  IMPORT_API_KEY: optionalString,

  // ── AI (OpenRouter) ─────────────────────────────────────────────────────────
  // Each model variable is also a feature switch: with the key or the model missing, that feature is skipped.
  OPENROUTER_API_KEY: optionalString,
  AI_MODEL_FEEDBACK: optionalString,
  AI_MODEL_NARRATIVE: optionalString,
  // Tutor chat. Falls back to AI_MODEL_FEEDBACK.
  AI_MODEL_CHAT: optionalString,
});

export type RawSettings = z.infer<typeof envSchema>;

function parseEnv(source: NodeJS.ProcessEnv): RawSettings {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}\n\nSee backend/.env.example for the full list of variables.`);
  }
  return result.data;
}

const raw = parseEnv(process.env);
const isProduction = raw.NODE_ENV === 'production';

const aiEnabled = Boolean(raw.OPENROUTER_API_KEY);
// With a key, every AI feature uses this model unless a variable picks another.
const DEFAULT_AI_MODEL = 'openai/gpt-4o-mini';
const pickModel = (value: string | undefined) => value ?? (aiEnabled ? DEFAULT_AI_MODEL : undefined);
const aiModels = {
  feedback: pickModel(raw.AI_MODEL_FEEDBACK),
  narrative: pickModel(raw.AI_MODEL_NARRATIVE),
  chat: pickModel(raw.AI_MODEL_CHAT ?? raw.AI_MODEL_FEEDBACK),
};
if (!aiEnabled) console.warn('[env] OPENROUTER_API_KEY is not set: all AI features are disabled.');

const corsOrigins = raw.FRONTEND_URL.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

export const settings = {
  nodeEnv: raw.NODE_ENV,
  isProduction,
  isTest: raw.NODE_ENV === 'test',
  port: raw.PORT,

  databaseUrl: raw.DATABASE_URL,
  // Managed Postgres providers terminate TLS with certificates the container does not have a CA for
  databaseSsl: isProduction && /sslmode=require/.test(raw.DATABASE_URL) ? ({ rejectUnauthorized: false } as const) : false,

  jwt: {
    accessSecret: raw.JWT_SECRET,
    accessTtl: '15m',
  },

  http: {
    corsOrigins,
    publicBaseUrl: raw.PUBLIC_BASE_URL,
    cookieSecure: raw.COOKIE_SECURE ?? isProduction,
    jsonBodyLimit: '5mb',
    trustProxy: raw.TRUST_PROXY,
  },

  uploads: {
    dir: raw.UPLOAD_DIR ?? path.join(process.cwd(), 'uploads'),
  },

  meta: {
    url: raw.META_URL.replace(/\/$/, ''),
    publicKey: (raw.META_PUBLIC_KEY ?? '').replace(/\\n/g, '\n'),
    serviceKey: raw.META_SERVICE_KEY ?? '',
    graceMs: raw.META_GRACE_MINUTES * 60_000,
  },

  monitoring: { sentryDsn: raw.SENTRY_DSN, heartbeatUrl: raw.HEARTBEAT_URL },

  importApiKey: raw.IMPORT_API_KEY,

  ai: {
    enabled: aiEnabled,
    apiKey: raw.OPENROUTER_API_KEY,
    baseUrl: 'https://openrouter.ai/api/v1',
    models: aiModels,
    /** Per-user AI call budget, enforced in-process (see the rate limiter). A safety cap beside the wallet. */
    rateLimit: { calls: 300, windowMs: 15 * 60 * 1000 },
    /** The tutor chat on its own: messages per student per day, and how long one reply may be. */
    chat: { perDay: 50, maxReplyTokens: 500 },
  },
} as const;

export type Settings = typeof settings;
