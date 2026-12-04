import crypto from 'node:crypto';
import net from 'node:net';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';
import type { ServerSupabaseClient } from './_shared/supabase.js';

const apiKey = process.env.GEMINI_API_KEY;
const genAI = new GoogleGenerativeAI(apiKey || '');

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

const MAX_PROMPT_LENGTH = parsePositiveIntEnv('GEMINI_MAX_PROMPT_LENGTH', 2000);
const RATE_LIMIT_WINDOW_SEC = parsePositiveIntEnv('GEMINI_RATE_LIMIT_WINDOW_SEC', 60);
const RATE_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_RATE_LIMIT_MAX_REQUESTS', 30);
const PREAUTH_IP_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_PREAUTH_IP_MAX_REQUESTS', 60);
const DAILY_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_DAILY_LIMIT_MAX_REQUESTS', 300);
const DAILY_WINDOW_SEC = 86400;
const AUTH_TIMEOUT_MS = 5000;
const GEMINI_TIMEOUT_MS = 15000;

const ALLOWED_KEYS = new Set(['prompt']);
const memoryRateLimitStore = new Map<string, { count: number; resetAt: number }>();
let cachedMaintenanceState: { checkedAt: number; maintenanceMode: boolean; message: string } | null = null;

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
  windowSeconds: number = RATE_LIMIT_WINDOW_SEC
): Promise<{ allowed: boolean; count: number; retryAfterSec: number } | null> {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return null;
  try {
    const baseUrl = UPSTASH_URL.replace(/\/+$/, '');
    const resp = await fetch(`${baseUrl}/pipeline`, {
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

    if (!resp.ok) return null;
    const results = await resp.json();
    const count = Number(results?.[0]?.result ?? 0);
    const ttl = Math.max(1, Number(results?.[2]?.result ?? windowSeconds));
    if (!Number.isFinite(count) || count <= 0) return null;

    return {
      allowed: count <= maxRequests,
      count,
      retryAfterSec: ttl,
    };
  } catch {
    return null;
  }
}

function isProductionStrictRateLimit(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.ENFORCE_SHARED_RATE_LIMIT === 'true';
}

async function recordGeminiTelemetry(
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
      p_service: 'gemini',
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
): Promise<{ allowed: boolean; count: number; retryAfterSec: number; unavailable?: boolean }> {
  const upstash = await checkUpstashRateLimit(`rl:preauth:gemini:${clientIp}`, PREAUTH_IP_MAX_REQUESTS);
  if (upstash) return upstash;

  if (supabaseUrl && serviceRoleKey) {
    try {
      const adminClient = createClient<any>(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
        },
      });
      const { data, error } = await adminClient.rpc('consume_preauth_rate_limit', {
        p_endpoint: 'gemini',
        p_client_key: clientIp,
        p_max_requests: PREAUTH_IP_MAX_REQUESTS,
        p_window_seconds: RATE_LIMIT_WINDOW_SEC,
      });
      if (!error && data && typeof data.allowed === 'boolean') {
        return {
          allowed: data.allowed,
          count: Number(data.count ?? 0),
          retryAfterSec: Number(data.retry_after_sec ?? RATE_LIMIT_WINDOW_SEC),
        };
      }
    } catch {
      // Check strict production policy before fallback
    }
  }

  if (isProductionStrictRateLimit()) {
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true };
  }
  return checkMemoryRateLimit(`preauth:gemini:${clientIp}`, PREAUTH_IP_MAX_REQUESTS);
}

async function checkSharedUserRateLimit(
  userId: string,
  token: string,
  maxRequests: number = RATE_LIMIT_MAX_REQUESTS,
  windowSeconds: number = RATE_LIMIT_WINDOW_SEC,
  endpointScope: 'gemini' | 'gemini_daily' = 'gemini'
): Promise<{ allowed: boolean; count: number; retryAfterSec: number; unavailable?: boolean }> {
  const upstashKey = endpointScope === 'gemini_daily' ? `rl:gemini:daily:user:${userId}` : `rl:gemini:user:${userId}`;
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
      console.warn('[Gemini] Shared rate-limit RPC unavailable:', error.code || 'error');
    }
  } catch {
    console.warn('[Gemini] Shared rate-limit check failed');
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

function sanitizeControlChars(input: string): string {
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

export default async function handler(req: any, res: any) {
  const startedAt = Date.now();
  const requestId =
    typeof req.headers?.['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
      ? req.headers['x-request-id'].trim().slice(0, 32)
      : crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Request-Id', requestId);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (!cors.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'gemini', event: 'cors_denied', requestId, status: 403 }));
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
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'preauth_rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Service temporarily unavailable. Please retry shortly.' });
  }
  if (!preAuthLimit.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'preauth_rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(preAuthLimit.retryAfterSec));
    return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'gemini', event: 'auth_missing', requestId, status: 401 }));
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7).trim();
  const authResult = await verifyToken(token);
  if (!authResult.authenticated || !authResult.userId) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'gemini', event: 'auth_invalid', requestId, status: 401 }));
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await checkSharedUserRateLimit(authResult.userId, token);
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    await recordGeminiTelemetry(token, 'rate_limited', 429, Date.now() - startedAt, requestId);
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  const dailyLimit = await checkSharedUserRateLimit(
    authResult.userId,
    token,
    DAILY_LIMIT_MAX_REQUESTS,
    DAILY_WINDOW_SEC,
    'gemini_daily'
  );
  res.setHeader('X-RateLimit-Daily-Limit', String(DAILY_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Daily-Remaining', String(Math.max(0, DAILY_LIMIT_MAX_REQUESTS - dailyLimit.count)));
  if (dailyLimit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'daily_rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!dailyLimit.allowed) {
    await recordGeminiTelemetry(token, 'rate_limited', 429, Date.now() - startedAt, requestId, 'daily_limit');
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'daily_rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(dailyLimit.retryAfterSec));
    return res.status(429).json({ error: 'Daily limit reached. Please try again tomorrow.' });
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

  const rawPrompt = req.body.prompt;
  if (typeof rawPrompt !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid prompt in request body' });
  }

  const prompt = sanitizeControlChars(rawPrompt).trim();
  if (prompt.length === 0) {
    return res.status(400).json({ error: 'Missing or invalid prompt in request body' });
  }

  if (prompt.length > MAX_PROMPT_LENGTH) {
    return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
  }

  if (!apiKey) {
    return res.status(500).json({ error: 'AI service is not configured on the server' });
  }

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
    // Single upstream call with strict timeout (no automatic retries to prevent duplicate billing)
    const result = await Promise.race([
      model.generateContent(prompt, { timeout: GEMINI_TIMEOUT_MS }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error('Upstream timeout'), { name: 'TimeoutError' })), GEMINI_TIMEOUT_MS + 500)
      ),
    ]);
    const text = result.response.text();
    const durationMs = Date.now() - startedAt;
    await recordGeminiTelemetry(token, 'success', 200, durationMs, requestId);
    console.info(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'success', requestId, userId: authResult.userId, status: 200, durationMs }));
    return res.status(200).json({ text });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const status = isTimeout ? 504 : 502;
    const message = error instanceof Error ? error.name : 'UnknownError';
    const durationMs = Date.now() - startedAt;
    await recordGeminiTelemetry(token, isTimeout ? 'timeout' : 'error', status, durationMs, requestId, message);
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'upstream_failure', requestId, userId: authResult.userId, status, durationMs, err: message }));
    return res.status(status).json({
      error: isTimeout ? 'AI service timed out' : 'Failed to generate content from AI',
    });
  }
}
