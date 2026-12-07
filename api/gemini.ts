import crypto from 'node:crypto';
import { GoogleGenerativeAI } from '@google/generative-ai';
import {
  checkMaintenanceMode,
  extractBearerToken,
  verifySupabaseToken,
  type MaintenanceCache,
} from './_shared/auth.js';
import { getTrustedClientIp } from './_shared/clientIp.js';
import { parsePositiveIntEnv } from './_shared/env.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from './_shared/http.js';
import {
  consumePreAuthRateLimit,
  consumeUserRateLimit,
  recordApiTelemetryEvent,
  type MemoryRateLimitEntry,
} from './_shared/rateLimit.js';

const MAX_PROMPT_LENGTH = parsePositiveIntEnv('GEMINI_MAX_PROMPT_LENGTH', 2000, 1);
const RATE_LIMIT_WINDOW_SEC = parsePositiveIntEnv('GEMINI_RATE_LIMIT_WINDOW_SEC', 60, 1);
const RATE_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_RATE_LIMIT_MAX_REQUESTS', 30, 1);
const PREAUTH_IP_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_PREAUTH_IP_MAX_REQUESTS', 60, 1);
const DAILY_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('GEMINI_DAILY_LIMIT_MAX_REQUESTS', 300, 1);
const DAILY_WINDOW_SEC = 86400;
const AUTH_TIMEOUT_MS = 5000;
const GEMINI_TIMEOUT_MS = 15000;

const ALLOWED_KEYS = new Set(['prompt']);
const memoryRateLimitStore = new Map<string, MemoryRateLimitEntry>();
const maintenanceCache: { current: MaintenanceCache | null } = { current: null };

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
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'POST, OPTIONS',
      headers: 'Content-Type, Authorization',
    });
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
  const preAuthLimit = await consumePreAuthRateLimit({
    endpoint: 'gemini',
    clientIp,
    maxRequests: PREAUTH_IP_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
  });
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

  const token = extractBearerToken(req);
  const authResult = token ? await verifySupabaseToken(token, AUTH_TIMEOUT_MS) : { authenticated: false };
  if (!token || !authResult.authenticated || !authResult.userId) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'gemini', event: 'auth_invalid', requestId, status: 401 }));
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await consumeUserRateLimit({
    upstashKey: `rl:gemini:user:${authResult.userId}`,
    endpointScope: 'gemini',
    userId: authResult.userId,
    token,
    maxRequests: RATE_LIMIT_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[GEMINI]',
  });
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    await recordApiTelemetryEvent({
      service: 'gemini',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  const dailyLimit = await consumeUserRateLimit({
    upstashKey: `rl:gemini:daily:user:${authResult.userId}`,
    endpointScope: 'gemini_daily',
    userId: authResult.userId,
    token,
    maxRequests: DAILY_LIMIT_MAX_REQUESTS,
    windowSeconds: DAILY_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[GEMINI]',
  });
  res.setHeader('X-RateLimit-Daily-Limit', String(DAILY_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Daily-Remaining', String(Math.max(0, DAILY_LIMIT_MAX_REQUESTS - dailyLimit.count)));
  if (dailyLimit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'daily_rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!dailyLimit.allowed) {
    await recordApiTelemetryEvent({
      service: 'gemini',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
      errorCode: 'daily_limit',
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'daily_rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(dailyLimit.retryAfterSec));
    return res.status(429).json({ error: 'Daily limit reached. Please try again tomorrow.' });
  }

  const maintenance = await checkMaintenanceMode(token, maintenanceCache, AUTH_TIMEOUT_MS);
  if (maintenance.active) {
    return res.status(503).json({ error: maintenance.message });
  }

  const parsedBody = parseJsonObjectBody(req, { maxBytes: 32 * 1024 });
  if (!parsedBody.ok) {
    return res.status(parsedBody.status).json({ error: parsedBody.error });
  }
  const body = parsedBody.data;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unexpected parameter in request body' });
    }
  }

  const rawPrompt = body.prompt;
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

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'AI service is not configured on the server' });
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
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
    await recordApiTelemetryEvent({
      service: 'gemini',
      outcome: 'success',
      statusCode: 200,
      durationMs,
      requestId,
    });
    console.info(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'success', requestId, userId: authResult.userId, status: 200, durationMs }));
    return res.status(200).json({ text });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const status = isTimeout ? 504 : 502;
    const message = error instanceof Error ? error.name : 'UnknownError';
    const durationMs = Date.now() - startedAt;
    await recordApiTelemetryEvent({
      service: 'gemini',
      outcome: isTimeout ? 'timeout' : 'error',
      statusCode: status,
      durationMs,
      requestId,
      errorCode: message,
    });
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/gemini', service: 'gemini', event: 'upstream_failure', requestId, userId: authResult.userId, status, durationMs, err: message }));
    return res.status(status).json({
      error: isTimeout ? 'AI service timed out' : 'Failed to generate content from AI',
    });
  }
}
