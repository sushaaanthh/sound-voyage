import crypto from 'node:crypto';

const APP_ORIGIN = process.env.APP_ORIGIN || '';
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_EVENTS = 30;
const ALLOWED_KEYS = new Set(['source', 'name', 'message', 'route', 'kind']);
const ALLOWED_KINDS = new Set(['runtime_error', 'unhandled_rejection', 'api_error', 'db_error', 'auth_error']);

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

async function checkUpstashTelemetryLimit(key: string): Promise<boolean | null> {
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
        ['INCR', `rl:telemetry:${key}`],
        ['EXPIRE', `rl:telemetry:${key}`, RATE_LIMIT_WINDOW_SEC, 'NX'],
      ]),
      signal: AbortSignal.timeout(1500),
    });
    if (!resp.ok) return null;
    const results = await resp.json();
    const count = Number(results?.[0]?.result ?? 0);
    return Number.isFinite(count) && count > 0 ? count <= RATE_LIMIT_MAX_EVENTS : null;
  } catch {
    return null;
  }
}

function checkMemoryRateLimit(key: string): boolean {
  const now = Date.now();
  if (rateLimitStore.size > 500) {
    for (const [k, v] of rateLimitStore.entries()) {
      if (v.resetAt <= now) rateLimitStore.delete(k);
    }
  }
  const existing = rateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (existing.count >= RATE_LIMIT_MAX_EVENTS) {
    return false;
  }
  existing.count += 1;
  return true;
}

function getTrustedClientIp(req: any): string {
  const vercelIp = req.headers?.['x-vercel-forwarded-for'];
  if (typeof vercelIp === 'string' && vercelIp.trim()) {
    return vercelIp.split(',')[0].trim();
  }
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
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
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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
  const sharedAllowed = await checkUpstashTelemetryLimit(clientIp);
  const allowed = sharedAllowed !== null ? sharedAllowed : checkMemoryRateLimit(`telemetry:${clientIp}`);
  if (!allowed) {
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid telemetry payload' });
  }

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
