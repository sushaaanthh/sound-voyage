import crypto from 'node:crypto';
import { getTrustedClientIp } from './_shared/clientIp.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from './_shared/http.js';
import { consumePreAuthRateLimit, type MemoryRateLimitEntry } from './_shared/rateLimit.js';

const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_EVENTS = 30;
const ALLOWED_KINDS = new Set([
  'runtime_error',
  'unhandled_rejection',
  'api_error',
  'db_error',
  'auth_error',
]);
const ALLOWED_KEYS = new Set(['kind', 'source', 'name', 'message', 'route']);
const memoryRateLimitStore = new Map<string, MemoryRateLimitEntry>();

function scrubSensitive(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/g, '[JWT_REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL_REDACTED]')
    .trim()
    .slice(0, maxLen);
}

export default async function handler(req: any, res: any) {
  const startedAt = Date.now();
  const requestId =
    typeof req.headers?.['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
      ? req.headers['x-request-id'].trim().slice(0, 32)
      : crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Request-Id', requestId);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'POST, OPTIONS',
      headers: 'Content-Type',
    });
  }

  if (!cors.allowed) {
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
  const limit = await consumePreAuthRateLimit({
    endpoint: 'telemetry',
    clientIp,
    maxRequests: RATE_LIMIT_MAX_EVENTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: 2500,
    upstashKey: `rl:telemetry:${clientIp}`,
    memoryKey: `telemetry:${clientIp}`,
  });
  if (limit.unavailable) {
    return res.status(503).json({ error: 'Telemetry rate limiter temporarily unavailable' });
  }
  if (!limit.allowed) {
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }

  const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
  if (!parsedBody.ok) {
    if (parsedBody.error === 'Malformed JSON body') {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    if (parsedBody.error === 'Invalid request body') {
      return res.status(400).json({ error: 'Invalid telemetry payload' });
    }
    return res.status(parsedBody.status).json({ error: parsedBody.error });
  }
  const body = parsedBody.data;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unexpected field in telemetry payload' });
    }
  }

  const kind = typeof body.kind === 'string' && ALLOWED_KINDS.has(body.kind) ? body.kind : 'runtime_error';
  const source = scrubSensitive(body.source, 64) || 'unknown';
  const name = scrubSensitive(body.name, 64) || 'Error';
  const message = scrubSensitive(body.message, 300) || 'Unhandled error';
  const route = scrubSensitive(body.route, 120).replace(/\?.*$/, '').replace(/#.*$/, '');

  console.error(
    JSON.stringify({
      ts: new Date().toISOString(),
      endpoint: '/api/telemetry',
      service: 'client-telemetry',
      requestId,
      kind,
      source,
      name,
      message,
      route,
      status: 202,
      durationMs: Date.now() - startedAt,
    })
  );

  return res.status(202).json({ accepted: true });
}
