import crypto from 'node:crypto';
import net from 'node:net';
import { createClient } from '@supabase/supabase-js';
import type { ServerSupabaseClient } from './_shared/supabase.js';

const supabaseUrl = process.env.VITE_DB_URL || process.env.DB_URL || '';
const supabaseAnonKey = process.env.VITE_DB_ANON_KEY || process.env.DB_ANON_KEY || '';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const MAX_TEXT_LENGTH = parsePositiveIntEnv('TTS_MAX_TEXT_LENGTH', 1000);
const RATE_LIMIT_WINDOW_SEC = parsePositiveIntEnv('TTS_RATE_LIMIT_WINDOW_SEC', 60);
const RATE_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('TTS_RATE_LIMIT_MAX_REQUESTS', 120);
const PREAUTH_IP_MAX_REQUESTS = parsePositiveIntEnv('TTS_PREAUTH_IP_MAX_REQUESTS', 180);
const DAILY_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('TTS_DAILY_LIMIT_MAX_REQUESTS', 2500);
const DAILY_WINDOW_SEC = 86400;
const AUTH_TIMEOUT_MS = 5000;
const AZURE_TIMEOUT_MS = 10000;

const ALLOWED_KEYS = new Set(['text', 'isPhoneme', 'contentType']);
const ALLOWED_CONTENT_TYPES = new Set(['question', 'word', 'phoneme']);
const memoryRateLimitStore = new Map<string, { count: number; resetAt: number }>();
let cachedMaintenanceState: { checkedAt: number; maintenanceMode: boolean; message: string } | null = null;

type RateLimitDiagnostic = {
  provider: 'upstash' | 'supabase';
  outcome: 'not_configured' | 'failed';
  reason: string;
  missingEnv?: string[];
  httpStatus?: number;
  errorCode?: string;
  errorName?: string;
  errorMessage?: string;
  commandIndex?: number;
};

function getSafeErrorName(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  return ['Error', 'TypeError', 'AbortError', 'TimeoutError'].includes(error.name)
    ? error.name
    : 'UnknownError';
}

function getSafeErrorMessage(error: unknown): string | undefined {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message
        : typeof error === 'string'
          ? error
          : undefined;
  if (!message) return undefined;
  return message
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/([?&](?:access_token|token|key|secret|password)=)[^&\s]*/gi, '$1[REDACTED]')
    .replace(/\b(access[_-]?token|api[_-]?key|token|secret|password|service[_-]?role[_-]?key)\b(\s*[:=]\s*)["']?[^"'\s,;)}]+/gi, '$1$2[REDACTED]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[REDACTED_VALUE]')
    .slice(0, 240);
}

function checkMemoryRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number = RATE_LIMIT_WINDOW_SEC
): { allowed: boolean; count: number; retryAfterSec: number } {
  const now = Date.now();
  if (memoryRateLimitStore.size > 500) {
    for (const [entryKey, entry] of memoryRateLimitStore.entries()) {
      if (entry.resetAt <= now) memoryRateLimitStore.delete(entryKey);
    }
  }

  const existing = memoryRateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryRateLimitStore.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return { allowed: true, count: 1, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      count: existing.count,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, count: existing.count, retryAfterSec: 0 };
}

async function checkUpstashRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number = RATE_LIMIT_WINDOW_SEC,
  diagnostics?: RateLimitDiagnostic[]
): Promise<{ allowed: boolean; count: number; retryAfterSec: number } | null> {
  const missingEnv = [
    ...(!UPSTASH_URL ? ['UPSTASH_REDIS_REST_URL'] : []),
    ...(!UPSTASH_TOKEN ? ['UPSTASH_REDIS_REST_TOKEN'] : []),
  ];
  if (missingEnv.length > 0) {
    diagnostics?.push({ provider: 'upstash', outcome: 'not_configured', reason: 'missing_environment', missingEnv });
    return null;
  }

  let response: Response;
  try {
    const baseUrl = UPSTASH_URL.replace(/\/+$/, '');
    response = await fetch(`${baseUrl}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, windowSeconds, 'NX'],
        ['TTL', key],
      ]),
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    const errorName = getSafeErrorName(error);
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: errorName === 'TimeoutError' || errorName === 'AbortError' ? 'request_timeout' : 'network_error',
      errorName,
      errorMessage: getSafeErrorMessage(error),
    });
    return null;
  }

  if (!response.ok) {
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: 'http_error',
      httpStatus: response.status,
    });
    return null;
  }

  let results: unknown;
  try {
    results = await response.json();
  } catch {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_json' });
    return null;
  }

  if (!Array.isArray(results) || results.length < 3) {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_pipeline_response' });
    return null;
  }
  const failedCommandIndex = results.findIndex(
    (result) => result && typeof result === 'object' && 'error' in result
  );
  if (failedCommandIndex >= 0) {
    const failedResult = results[failedCommandIndex];
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: 'redis_command_error',
      commandIndex: failedCommandIndex,
      errorMessage: getSafeErrorMessage(
        failedResult && typeof failedResult === 'object' && 'error' in failedResult
          ? failedResult.error
          : undefined
      ),
    });
    return null;
  }

  const count = Number(results[0]?.result);
  if (!Number.isSafeInteger(count) || count <= 0) {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_counter_value' });
    return null;
  }
  const rawTtl = Number(results[2]?.result);
  const retryAfterSec = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.ceil(rawTtl) : windowSeconds;
  return {
    allowed: count <= maxRequests,
    count,
    retryAfterSec,
  };
}

function isProductionStrictRateLimit(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.ENFORCE_SHARED_RATE_LIMIT === 'true';
}

async function recordTtsTelemetry(
  _token: string,
  outcome: 'success' | 'error' | 'timeout' | 'rate_limited',
  statusCode: number,
  durationMs: number,
  requestId: string,
  errorCode?: string
): Promise<void> {
  try {
    if (!supabaseUrl || !serviceRoleKey) return;
    const client = createClient<any>(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2000) }),
      },
    });
    await client.rpc('record_api_telemetry_event', {
      p_service: 'tts',
      p_outcome: outcome,
      p_status_code: statusCode,
      p_duration_ms: durationMs,
      p_error_code: errorCode ?? null,
      p_request_id: requestId,
    });
  } catch {
    // Non-fatal telemetry logging failure
  }
}

async function checkSharedPreAuthRateLimit(
  clientIp: string
): Promise<{
  allowed: boolean;
  count: number;
  retryAfterSec: number;
  unavailable?: boolean;
  diagnostics?: RateLimitDiagnostic[];
}> {
  const diagnostics: RateLimitDiagnostic[] = [];
  const upstash = await checkUpstashRateLimit(
    `rl:preauth:tts:${clientIp}`,
    PREAUTH_IP_MAX_REQUESTS,
    RATE_LIMIT_WINDOW_SEC,
    diagnostics
  );
  if (upstash) return upstash;

  const missingSupabaseEnv = [
    ...(!supabaseUrl ? ['VITE_DB_URL or DB_URL'] : []),
    ...(!serviceRoleKey ? ['SUPABASE_SERVICE_ROLE_KEY'] : []),
  ];
  if (missingSupabaseEnv.length > 0) {
    diagnostics.push({
      provider: 'supabase',
      outcome: 'not_configured',
      reason: 'missing_environment',
      missingEnv: missingSupabaseEnv,
    });
  } else {
    try {
      const adminClient = createClient<any>(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
        },
      });
      const { data, error } = await adminClient.rpc('consume_preauth_rate_limit', {
        p_endpoint: 'tts',
        p_client_key: clientIp,
        p_max_requests: PREAUTH_IP_MAX_REQUESTS,
        p_window_seconds: RATE_LIMIT_WINDOW_SEC,
      });
      if (error) {
        const errorCode = typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
          ? error.code
          : undefined;
        diagnostics.push({
          provider: 'supabase',
          outcome: 'failed',
          reason: 'rpc_error',
          errorCode,
          errorMessage: getSafeErrorMessage(error.message),
        });
      } else if (data && typeof data.allowed === 'boolean') {
        return {
          allowed: data.allowed,
          count: Number(data.count ?? 0),
          retryAfterSec: Number(data.retry_after_sec ?? RATE_LIMIT_WINDOW_SEC),
        };
      } else {
        diagnostics.push({ provider: 'supabase', outcome: 'failed', reason: 'invalid_rpc_response' });
      }
    } catch (error) {
      diagnostics.push({
        provider: 'supabase',
        outcome: 'failed',
        reason: 'rpc_exception',
        errorName: getSafeErrorName(error),
        errorMessage: getSafeErrorMessage(error),
      });
    }
  }

  if (isProductionStrictRateLimit()) {
    if (diagnostics.length === 0) {
      diagnostics.push({
        provider: 'upstash',
        outcome: 'failed',
        reason: 'provider_returned_no_decision_or_diagnostic',
      });
    }
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true, diagnostics };
  }
  return checkMemoryRateLimit(`preauth:tts:${clientIp}`, PREAUTH_IP_MAX_REQUESTS);
}

async function checkSharedUserRateLimit(
  userId: string,
  token: string,
  maxRequests: number = RATE_LIMIT_MAX_REQUESTS,
  windowSeconds: number = RATE_LIMIT_WINDOW_SEC,
  endpointScope: 'tts' | 'tts_daily' = 'tts'
): Promise<{ allowed: boolean; count: number; retryAfterSec: number; unavailable?: boolean }> {
  const upstashKey = endpointScope === 'tts_daily' ? `rl:tts:daily:user:${userId}` : `rl:tts:user:${userId}`;
  const upstash = await checkUpstashRateLimit(upstashKey, maxRequests, windowSeconds);
  if (upstash) return upstash;

  try {
    const client = createClient<any>(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: { Authorization: `Bearer ${token}` },
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
      },
    });
    const { data, error } = await client.rpc('consume_api_rate_limit', {
      p_endpoint: endpointScope,
      p_max_requests: maxRequests,
      p_window_seconds: windowSeconds,
    });

    if (!error && data && typeof data.allowed === 'boolean') {
      return {
        allowed: data.allowed,
        count: Number(data.count ?? 0),
        retryAfterSec: Number(data.retry_after_sec ?? windowSeconds),
      };
    }

    if (error) {
      console.warn('[TTS] Shared rate-limit RPC unavailable:', error.code || 'error');
    }
  } catch {
    console.warn('[TTS] Shared rate-limit check failed');
  }

  if (isProductionStrictRateLimit()) {
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true };
  }
  return checkMemoryRateLimit(`${endpointScope}:${userId}`, maxRequests, windowSeconds);
}

function getTrustedClientIp(req: any): string {
  const vercelIp = req.headers?.['x-vercel-forwarded-for'];
  if (typeof vercelIp === 'string' && vercelIp.trim()) {
    const candidate = vercelIp.split(',')[0].trim();
    if (net.isIP(candidate)) return candidate;
  }
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    const candidate = realIp.trim();
    if (net.isIP(candidate)) return candidate;
  }
  const remoteAddr = req.socket?.remoteAddress;
  if (typeof remoteAddr === 'string' && net.isIP(remoteAddr.trim())) {
    return remoteAddr.trim();
  }
  return 'unknown';
}

function resolveCorsOrigin(req: any): { allowed: boolean; originHeader: string | null } {
  const rawOrigin = req.headers?.origin;
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return { allowed: true, originHeader: null };
  }

  const requestOrigin = rawOrigin.replace(/\/+$/, '');
  const configured = APP_ORIGIN.split(',')
    .map((o: string) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.length > 0) {
    if (configured.includes(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    const isProd = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
    if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    return { allowed: false, originHeader: null };
  }

  const host = req.headers?.host;
  if (host && (requestOrigin === `https://${host}` || requestOrigin === `http://${host}`)) {
    return { allowed: true, originHeader: requestOrigin };
  }

  return { allowed: false, originHeader: null };
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeControlChars(input: string): string {
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function isValidPhoneme(text: string): boolean {
  return /^[\s\/a-zA-Z0-9ˌˈːáéíóúàèìòùâêîôûäëïöüãõñçÇ-]+$/.test(text);
}

async function isMaintenanceModeActive(token: string): Promise<{ active: boolean; message: string }> {
  const now = Date.now();
  if (cachedMaintenanceState && now - cachedMaintenanceState.checkedAt < 15000) {
    return { active: cachedMaintenanceState.maintenanceMode, message: cachedMaintenanceState.message };
  }
  try {
    if (!supabaseUrl || !supabaseAnonKey) return { active: false, message: '' };
    const client = createClient<any>(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: { Authorization: `Bearer ${token}` },
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
      },
    });
    const { data, error } = await client.rpc('get_public_platform_config');
    if (error || !Array.isArray(data) || !data[0]) {
      return { active: false, message: '' };
    }
    const maintenanceMode = Boolean(data[0].maintenance_mode);
    const message = typeof data[0].maintenance_message === 'string' && data[0].maintenance_message.trim()
      ? data[0].maintenance_message.trim()
      : 'Sound Voyage is currently undergoing scheduled maintenance.';
    cachedMaintenanceState = { checkedAt: now, maintenanceMode, message };
    return { active: maintenanceMode, message };
  } catch {
    return { active: false, message: '' };
  }
}

async function verifyToken(token: string): Promise<{ authenticated: boolean; userId?: string }> {
  try {
    if (!supabaseUrl || !supabaseAnonKey) return { authenticated: false };
    if (!token || token.length > 4096 || token.split('.').length !== 3) {
      return { authenticated: false };
    }
    const client: ServerSupabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
      },
    });
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) return { authenticated: false };
    return { authenticated: true, userId: user.id };
  } catch {
    return { authenticated: false };
  }
}

const MULTI_OR_VOWEL_PHONEMES: Record<string, string> = {
  'b': 'buh',
  'c': 'ka',
  'k': 'ka',
  'd': 'duh',
  'f': 'fa',
  'g': 'gah',
  'h': 'huh',
  'j': 'juh',
  'l': 'la',
  'm': 'ma',
  'n': 'na',
  'p': 'pa',
  'r': 'rah',
  's': 'sa',
  't': 'tuh',
  'w': 'waa',
  'z': 'za',
  'sh': 'sha',
  'th': 'tha',
  'ch': 'chaa',
  'sp': 'spuh',
  'tr': 'truh',
  'cl': 'kluh',
  'pr': 'pruh',
  'fl': 'fluh',
  'bl': 'bluh',
  'sw': 'swuh',
  'pl': 'pluh',
  'cr': 'kruh',
  'fi': 'fih',
  'ae': 'ae',
  'a': 'aa',
  'i': 'ih',
  'o': 'aww',
  'u': 'uhh',
  'ee': 'eeh',
};

export function formatSSMLBody(text: string, isPhoneme: boolean): string {
  const cleanText = sanitizeControlChars(text);

  if (isPhoneme) {
    const clean = cleanText.replace(/\//g, '').trim().toLowerCase().replace(/^(hard|short|soft|long)\s+/, '');
    if (clean === 'ae') {
      return '<phoneme alphabet="ipa" ph="æ">ae</phoneme>';
    }
    if (MULTI_OR_VOWEL_PHONEMES[clean]) {
      return `<sub alias="${MULTI_OR_VOWEL_PHONEMES[clean]}">${escapeXml(clean)}</sub>`;
    }
    return escapeXml(clean);
  }

  // Strictly allow only safe <break time="...ms"/>, <sub alias="...">...</sub>, and <phoneme alphabet="ipa" ph="...">...</phoneme> tags with XML-escaped content
  if (/<(break|sub|phoneme)\b/i.test(cleanText)) {
    const tagRegex = /(<break\s+time="\d{1,4}ms"\s*\/>|<sub\s+alias="[a-zA-Z0-9\s'-]{1,32}">[^<>]*<\/sub>|<phoneme\s+alphabet="ipa"\s+ph="[^"<>]{1,16}">[^<>]*<\/phoneme>)/gi;
    const parts = cleanText.split(tagRegex);
    return parts.map((part) => {
      const breakMatch = /^<break\s+time="(\d{1,4}ms)"\s*\/>$/i.exec(part);
      if (breakMatch) {
        return `<break time="${breakMatch[1]}"/>`;
      }
      const subMatch = /^<sub\s+alias="([a-zA-Z0-9\s'-]{1,32})">([^<>]*)<\/sub>$/i.exec(part);
      if (subMatch) {
        return `<sub alias="${escapeXml(subMatch[1])}">${escapeXml(subMatch[2])}</sub>`;
      }
      const phonemeMatch = /^<phoneme\s+alphabet="ipa"\s+ph="([^"<>]{1,16})">([^<>]*)<\/phoneme>$/i.exec(part);
      if (phonemeMatch) {
        return `<phoneme alphabet="ipa" ph="${escapeXml(phonemeMatch[1])}">${escapeXml(phonemeMatch[2])}</phoneme>`;
      }
      return escapeXml(part);
    }).join('');
  }

  return escapeXml(cleanText);
}

async function fetchAzureAudioWithTimeout(endpoint: string, key: string, ssml: string): Promise<Response> {
  const sendRequest = () =>
    fetch(endpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3',
        'User-Agent': 'SoundVoyageApp',
      },
      body: ssml,
      signal: AbortSignal.timeout(AZURE_TIMEOUT_MS),
    });

  const first = await sendRequest();
  // Retry once with brief jittered backoff only on transient 502/503 server errors
  if (first.status === 502 || first.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 250 + Math.floor(Math.random() * 150)));
    return sendRequest();
  }
  return first;
}

export default async function handler(req: any, res: any) {
  const startedAt = Date.now();
  const requestId =
    typeof req.headers?.['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
      ? req.headers['x-request-id'].trim().slice(0, 32)
      : crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Request-Id', requestId);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (!cors.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'cors_denied', requestId, status: 403 }));
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const clientIp = getTrustedClientIp(req);
  const preAuthLimit = await checkSharedPreAuthRateLimit(clientIp);
  if (preAuthLimit.unavailable) {
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      endpoint: '/api/tts',
      service: 'tts',
      event: 'preauth_rate_limiter_unavailable',
      requestId,
      status: 503,
      durationMs: Date.now() - startedAt,
      rateLimitDiagnosticsVersion: 2,
      rateLimitConfiguration: {
        upstashConfigured: Boolean(UPSTASH_URL && UPSTASH_TOKEN),
        supabaseServiceRoleConfigured: Boolean(supabaseUrl && serviceRoleKey),
      },
      rateLimitProviders: preAuthLimit.diagnostics,
    }));
    res.setHeader('Retry-After', String(preAuthLimit.retryAfterSec));
    return res.status(503).json({
      error: 'TTS rate limiting is temporarily unavailable. Please retry shortly.',
      code: 'PREAUTH_RATE_LIMITER_UNAVAILABLE',
      requestId,
    });
  }
  if (!preAuthLimit.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'preauth_rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(preAuthLimit.retryAfterSec));
    return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'auth_missing', requestId, status: 401 }));
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7).trim();
  const authResult = await verifyToken(token);
  if (!authResult.authenticated || !authResult.userId) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'auth_invalid', requestId, status: 401 }));
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await checkSharedUserRateLimit(authResult.userId, token);
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    await recordTtsTelemetry(token, 'rate_limited', 429, Date.now() - startedAt, requestId);
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  const dailyLimit = await checkSharedUserRateLimit(
    authResult.userId,
    token,
    DAILY_LIMIT_MAX_REQUESTS,
    DAILY_WINDOW_SEC,
    'tts_daily'
  );
  res.setHeader('X-RateLimit-Daily-Limit', String(DAILY_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Daily-Remaining', String(Math.max(0, DAILY_LIMIT_MAX_REQUESTS - dailyLimit.count)));
  if (dailyLimit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'daily_rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!dailyLimit.allowed) {
    await recordTtsTelemetry(token, 'rate_limited', 429, Date.now() - startedAt, requestId, 'daily_limit');
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'daily_rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(dailyLimit.retryAfterSec));
    return res.status(429).json({ error: 'Daily audio usage limit reached. Please try again tomorrow.' });
  }

  const maintenance = await isMaintenanceModeActive(token);
  if (maintenance.active) {
    return res.status(503).json({ error: maintenance.message });
  }

  const contentTypeHeader = req.headers?.['content-type'];
  if (typeof contentTypeHeader === 'string' && !contentTypeHeader.toLowerCase().includes('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  for (const key of Object.keys(req.body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unexpected parameter in request body' });
    }
  }

  const { text: rawText, isPhoneme, contentType } = req.body;
  const region = process.env.AZURE_SPEECH_REGION?.trim();
  const key = process.env.AZURE_SPEECH_KEY?.trim();

  if (typeof rawText !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid text in request body' });
  }

  const text = sanitizeControlChars(rawText);
  if (text.length > MAX_TEXT_LENGTH || text.trim().length === 0) {
    return res.status(400).json({ error: 'Missing or invalid text in request body' });
  }

  if (isPhoneme !== undefined && typeof isPhoneme !== 'boolean') {
    return res.status(400).json({ error: 'Invalid isPhoneme flag in request body' });
  }

  if (contentType !== undefined && (typeof contentType !== 'string' || !ALLOWED_CONTENT_TYPES.has(contentType))) {
    return res.status(400).json({ error: 'Invalid contentType in request body' });
  }

  if (isPhoneme && !isValidPhoneme(text)) {
    return res.status(400).json({ error: 'Invalid phoneme format' });
  }

  if (!region || !key || !/^[a-z0-9-]+$/i.test(region)) {
    return res.status(500).json({ error: 'Azure Speech credentials are not configured on the server' });
  }

  const endpoint = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;

  // Lock voice to en-IN-NeerjaNeural with <prosody rate="-20%"> for full questions and <prosody rate="-25%"> for isolated words
  let prosodyRate = '-25%';
  if (contentType === 'question') {
    prosodyRate = '-20%';
  } else if (contentType === 'word' || contentType === 'phoneme') {
    prosodyRate = '-25%';
  }

  const ssmlContent = formatSSMLBody(text, Boolean(isPhoneme));

  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-IN">
    <voice name="en-IN-NeerjaNeural">
      <prosody rate="${prosodyRate}">
        ${ssmlContent}
      </prosody>
    </voice>
  </speak>`;

  try {
    const response = await fetchAzureAudioWithTimeout(endpoint, key, ssml);

    if (!response.ok) {
      const durationMs = Date.now() - startedAt;
      await recordTtsTelemetry(token, 'error', 502, durationMs, requestId, `http_${response.status}`);
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_error', requestId, userId: authResult.userId, status: 502, upstreamStatus: response.status, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed' });
    }

    const upstreamType = response.headers?.get('content-type') || '';
    if (upstreamType && !upstreamType.toLowerCase().includes('audio/') && !upstreamType.toLowerCase().includes('application/octet-stream')) {
      const durationMs = Date.now() - startedAt;
      await recordTtsTelemetry(token, 'error', 502, durationMs, requestId, 'invalid_upstream_content_type');
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_invalid_type', requestId, userId: authResult.userId, status: 502, upstreamType, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed: invalid upstream audio format' });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0) {
      const durationMs = Date.now() - startedAt;
      await recordTtsTelemetry(token, 'error', 502, durationMs, requestId, 'empty_upstream_audio');
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_empty_audio', requestId, userId: authResult.userId, status: 502, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed: empty audio response' });
    }

    const durationMs = Date.now() - startedAt;

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, no-store');
    await recordTtsTelemetry(token, 'success', 200, durationMs, requestId);
    console.info(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'success', requestId, userId: authResult.userId, status: 200, durationMs }));
    return res.send(buffer);
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const status = isTimeout ? 504 : 502;
    const errName = error instanceof Error ? error.name : 'UnknownError';
    const durationMs = Date.now() - startedAt;
    await recordTtsTelemetry(token, isTimeout ? 'timeout' : 'error', status, durationMs, requestId, errName);
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_failure', requestId, userId: authResult.userId, status, durationMs, err: errName }));
    return res.status(status).json({
      error: isTimeout ? 'Audio service timed out' : 'Audio generation failed',
    });
  }
}
