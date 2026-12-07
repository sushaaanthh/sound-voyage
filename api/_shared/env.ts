/**
 * Shared server-side environment configuration readers.
 * Reads process.env dynamically per call so test overrides and serverless cold/warm reloads stay consistent.
 * Server-only secrets must never carry a VITE_ prefix.
 */

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

export interface UpstashEnvConfig {
  url: string;
  token: string;
}

export interface VapidEnvConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function getSupabaseConfig(): SupabaseEnvConfig {
  return {
    url: (process.env.DB_URL || process.env.VITE_DB_URL || '').trim().replace(/\/+$/, ''),
    anonKey: (process.env.DB_ANON_KEY || process.env.VITE_DB_ANON_KEY || '').trim(),
    serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
  };
}

export function getUpstashConfig(): UpstashEnvConfig {
  return {
    url: (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, ''),
    token: (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
  };
}

export function getVapidConfig(): VapidEnvConfig {
  return {
    publicKey: (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim(),
    privateKey: (process.env.VAPID_PRIVATE_KEY || '').trim(),
    subject: (process.env.VAPID_SUBJECT || 'mailto:support@samvidhpsychservices.org').trim(),
  };
}

export function getAppOriginConfig(): string {
  return (process.env.APP_ORIGIN || '').trim();
}

export function isProductionStrictRateLimit(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.ENFORCE_SHARED_RATE_LIMIT === 'true';
}

export function isProdEnvironment(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
}

export function parsePositiveIntEnv(name: string, fallback: number, min = 1, max = 100_000): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}
