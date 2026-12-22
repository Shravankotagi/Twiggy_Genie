import { z } from 'zod';

const booleanStringSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(10000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  MCP_INTERNAL_TOKEN_SECRET: z
    .string()
    .min(16, 'MCP_INTERNAL_TOKEN_SECRET must be at least 16 characters'),
  CSRF_SECRET: z.string().min(16, 'CSRF_SECRET must be at least 16 characters'),
  WEB_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  ENFORCE_OPEN_HOURS: booleanStringSchema,
  ETA_ROAD_FACTOR: z.coerce.number().positive().default(1.3),
  ETA_SPEED_KMH: z.coerce.number().positive().default(20),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Parse and validate backend server environment variables with Zod. */
export function parseServerEnv(raw: Record<string, string | undefined> = process.env): ServerEnv {
  return serverEnvSchema.parse(raw);
}

export const webEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  BACKEND_ORIGIN: z.string().min(1).default('http://localhost:10000'),
  NEXT_PUBLIC_BACKEND_ORIGIN: z.string().min(1).default('http://localhost:10000'),
  MCP_INTERNAL_TOKEN_SECRET: z
    .string()
    .min(16, 'MCP_INTERNAL_TOKEN_SECRET must be at least 16 characters'),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1, 'GOOGLE_GENERATIVE_AI_API_KEY is required'),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
});

export type WebEnv = z.infer<typeof webEnvSchema>;

/** Parse and validate Next.js Genie server environment variables with Zod. */
export function parseWebEnv(raw: Record<string, string | undefined> = process.env): WebEnv {
  return webEnvSchema.parse(raw);
}
