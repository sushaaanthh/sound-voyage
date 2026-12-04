import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { ServerSupabaseClient } from '../_shared/supabase.js';

const supabaseUrl = process.env.VITE_DB_URL || process.env.DB_URL || '';
const supabaseAnonKey = process.env.VITE_DB_ANON_KEY || process.env.DB_ANON_KEY || '';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_REQUESTS = 60;
const AUTH_TIMEOUT_MS = 5000;
const PUSH_TIMEOUT_MS = 8000;
const DEDUP_WINDOW_SEC = 10;
const DEDUP_WINDOW_MS = DEDUP_WINDOW_SEC * 1000;
const PUSH_CONCURRENCY = 8;
const PUSH_MAX_BATCH = 250;
const PUSH_BATCH_DEADLINE_MS = 18000;

const ALLOWED_EVENTS = new Set(['assignment_updated', 'progress_update', 'security_alert']);
const ALLOWED_KEYS = new Set(['eventType', 'progressorId', 'badgeEarned', 'gameName']);

const memoryRateLimitStore = new Map<string, { count: number; resetAt: number }>();
const recentDeduplicationStore = new Map<string, number>();

function checkMemoryRateLimit(key: string): { allowed: boolean; count: number; retryAfterSec: number } {
  const now = Date.now();
  if (memoryRateLimitStore.size > 500) {
    for (const [k, v] of memoryRateLimitStore.entries()) {
      if (v.resetAt <= now) memoryRateLimitStore.delete(k);
    }
  }
  const existing = memoryRateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryRateLimitStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_SEC * 1000 });
    return { allowed: true, count: 1, retryAfterSec: 0 };
  }
  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    return {
      allowed: false,
      count: existing.count,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true, count: existing.count, retryAfterSec: 0 };
}

function isDuplicateEvent(dedupKey: string): boolean {
  const now = Date.now();
  if (recentDeduplicationStore.size > 500) {
    for (const [k, exp] of recentDeduplicationStore.entries()) {
      if (exp <= now) recentDeduplicationStore.delete(k);
    }
  }
  const existing = recentDeduplicationStore.get(dedupKey);
  if (existing && existing > now) {
    return true;
  }
  recentDeduplicationStore.set(dedupKey, now + DEDUP_WINDOW_MS);
  return false;
}

async function isDuplicateEventDistributed(
  userId: string,
  eventType: string,
  progressorId: string | undefined,
  badgeEarned: boolean,
  client: ReturnType<typeof createClient<any>>
): Promise<{ duplicate: boolean; unavailable?: boolean }> {
  const dedupKey = `${eventType}:${userId}:${progressorId || 'self'}:${badgeEarned}`;
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      const baseUrl = UPSTASH_URL.replace(/\/+$/, '');
      const resp = await fetch(`${baseUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${UPSTASH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([['SET', `dedup:push:${dedupKey}`, '1', 'NX', 'EX', DEDUP_WINDOW_SEC]]),
        signal: AbortSignal.timeout(2000),
      });
      if (resp.ok) {
        const results = await resp.json();
        return { duplicate: results?.[0]?.result !== 'OK' };
      }
    } catch {
      // Fall through to Postgres RPC dedup
    }
  }

  try {
    const { data, error } = await client.rpc('check_push_dedup', {
      p_event_type: eventType,
      p_progressor_id: progressorId ?? null,
      p_badge_earned: badgeEarned,
      p_ttl_seconds: DEDUP_WINDOW_SEC,
    });
    if (!error && typeof data === 'boolean') {
      return { duplicate: data };
    }
  } catch {
    // Check strict production policy before fallback
  }

  if (isProductionStrictRateLimit()) {
    return { duplicate: false, unavailable: true };
  }
  return { duplicate: isDuplicateEvent(dedupKey) };
}

function isProductionStrictRateLimit(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.ENFORCE_SHARED_RATE_LIMIT === 'true';
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const count = Math.min(concurrency, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (index < items.length) {
      const currentIndex = index++;
      await worker(items[currentIndex]);
    }
  });
  await Promise.all(runners);
}

async function recordPushApiTelemetry(
  outcome: 'success' | 'error' | 'rate_limited',
  statusCode: number,
  durationMs: number,
  requestId: string,
  errorCode?: string
): Promise<void> {
  try {
    if (!supabaseUrl || !serviceRoleKey) return;
    const adminClient = createClient<any>(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2000) }),
      },
    });
    await adminClient.rpc('record_api_telemetry_event', {
      p_service: 'push',
      p_outcome: outcome,
      p_status_code: statusCode,
      p_duration_ms: durationMs,
      p_error_code: errorCode ?? null,
      p_request_id: requestId,
    });
  } catch {
    // Non-fatal telemetry failure
  }
}

async function checkUpstashRateLimit(key: string): Promise<{ allowed: boolean; count: number; retryAfterSec: number } | null> {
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
        ['EXPIRE', key, RATE_LIMIT_WINDOW_SEC, 'NX'],
        ['TTL', key],
      ]),
      signal: AbortSignal.timeout(2000),
    });
    if (!resp.ok) return null;
    const results = await resp.json();
    const count = Number(results?.[0]?.result ?? 0);
    const ttl = Math.max(1, Number(results?.[2]?.result ?? RATE_LIMIT_WINDOW_SEC));
    if (!Number.isFinite(count) || count <= 0) return null;
    return { allowed: count <= RATE_LIMIT_MAX_REQUESTS, count, retryAfterSec: ttl };
  } catch {
    return null;
  }
}

async function checkSharedUserRateLimit(
  userId: string,
  client: ReturnType<typeof createClient<any>>
): Promise<{ allowed: boolean; count: number; retryAfterSec: number; unavailable?: boolean }> {
  const upstash = await checkUpstashRateLimit(`rl:push:user:${userId}`);
  if (upstash) return upstash;

  try {
    const { data, error } = await client.rpc('consume_api_rate_limit', {
      p_endpoint: 'push',
      p_max_requests: RATE_LIMIT_MAX_REQUESTS,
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
    // Check strict production policy before local fallback
  }

  if (isProductionStrictRateLimit()) {
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true };
  }
  return checkMemoryRateLimit(`push:${userId}`);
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

function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 12 || endpoint.length > 2048) return false;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return !(
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * Generates an RFC 8292 VAPID Authorization header (`vapid t=..., k=...`) using ES256.
 */
export function buildVapidAuthHeader(
  endpoint: string,
  subject: string,
  vapidPublicKey: string,
  vapidPrivateKey: string
): string {
  const pubBuf = Buffer.from(vapidPublicKey, 'base64url');
  const privBuf = Buffer.from(vapidPrivateKey, 'base64url');
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04 || privBuf.length !== 32) {
    throw new Error('Invalid VAPID key format');
  }

  const audience = new URL(endpoint).origin;
  const headerB64 = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: subject,
    })
  ).toString('base64url');

  const unsignedToken = `${headerB64}.${payloadB64}`;
  const privateKeyObj = crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubBuf.subarray(1, 33).toString('base64url'),
      y: pubBuf.subarray(33, 65).toString('base64url'),
      d: privBuf.toString('base64url'),
    },
    format: 'jwk',
  });

  const signature = crypto.sign('sha256', Buffer.from(unsignedToken, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });

  return `vapid t=${unsignedToken}.${signature.toString('base64url')}, k=${vapidPublicKey}`;
}

/**
 * Encrypts a push payload per RFC 8291 (`aes128gcm`) using Node built-in crypto.
 */
export function encryptWebPushPayload(
  plaintext: string,
  p256dhBase64Url: string,
  authBase64Url: string
): Buffer {
  const uaPublic = Buffer.from(p256dhBase64Url, 'base64url');
  const authSecret = Buffer.from(authBase64Url, 'base64url');

  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) {
    throw new Error('Invalid subscriber keys');
  }

  const localEcdh = crypto.createECDH('prime256v1');
  localEcdh.generateKeys();
  const asPublic = localEcdh.getPublicKey();
  const ecdhSecret = localEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const paddedPlaintext = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const recordSizeBuf = Buffer.alloc(4);
  recordSizeBuf.writeUInt32BE(4096, 0);

  return Buffer.concat([
    salt,
    recordSizeBuf,
    Buffer.from([asPublic.length]),
    asPublic,
    ciphertext,
    authTag,
  ]);
}

function buildNotificationPayload(
  eventType: string,
  recipientRole: string,
  progressorId: string | undefined,
  badgeEarned: boolean
): { title: string; body: string; url: string; tag: string } {
  // Never include sensitive clinical details, child PII, scores, or diagnoses in OS previews
  if (eventType === 'assignment_updated') {
    if (recipientRole === 'progressor') {
      return {
        title: 'New Sound Voyage Activity',
        body: 'Your practitioner assigned a new level for your voyage!',
        url: progressorId ? `/progressor/${encodeURIComponent(progressorId)}` : '/',
        tag: `sv-assignment-${progressorId || 'general'}`,
      };
    }
    return {
      title: 'Sound Voyage Activity Update',
      body: 'A new practice activity was assigned for your child.',
      url: '/parent',
      tag: `sv-parent-assignment-${progressorId || 'general'}`,
    };
  }

  if (eventType === 'progress_update') {
    if (recipientRole === 'parent') {
      return {
        title: badgeEarned ? 'New Mastery Achievement' : 'Sound Voyage Progress Update',
        body: badgeEarned
          ? 'Your child unlocked a new Mastery Badge on Sound Voyage!'
          : 'Your child completed a practice activity on Sound Voyage.',
        url: '/parent',
        tag: `sv-progress-${progressorId || 'child'}`,
      };
    }
    return {
      title: 'Progressor Activity Update',
      body: badgeEarned
        ? 'An assigned progressor earned a new Mastery Badge.'
        : 'An assigned progressor completed a practice activity.',
      url: '/practitioner',
      tag: `sv-prac-progress-${progressorId || 'child'}`,
    };
  }

  return {
    title: 'Sound Voyage Security Notice',
    body: 'Your account password was recently updated.',
    url: '/',
    tag: 'sv-security-alert',
  };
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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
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

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const token = authHeader.slice(7).trim();
  if (!supabaseUrl || !supabaseAnonKey || token.split('.').length !== 3 || token.length > 4096) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const client: ServerSupabaseClient = createClient<any>(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
    },
  });

  const { data: { user }, error: userError } = await client.auth.getUser(token);
  if (userError || !user) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await checkSharedUserRateLimit(user.id, client);
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/push/send', service: 'push-send', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    await recordPushApiTelemetry('rate_limited', 429, Date.now() - startedAt, requestId);
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/push/send', service: 'push-send', event: 'rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }

  const contentType = req.headers?.['content-type'];
  if (typeof contentType === 'string' && !contentType.toLowerCase().includes('application/json')) {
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

  const { eventType, progressorId, badgeEarned } = req.body;
  if (typeof eventType !== 'string' || !ALLOWED_EVENTS.has(eventType)) {
    return res.status(400).json({ error: 'Invalid push eventType' });
  }

  if (progressorId !== undefined && (typeof progressorId !== 'string' || progressorId.length > 64)) {
    return res.status(400).json({ error: 'Invalid progressorId' });
  }

  if (badgeEarned !== undefined && typeof badgeEarned !== 'boolean') {
    return res.status(400).json({ error: 'Invalid badgeEarned flag' });
  }

  const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const vapidSubject = (process.env.VAPID_SUBJECT || 'mailto:support@samvidhpsychservices.org').trim();

  if (!vapidPublicKey || !vapidPrivateKey) {
    return res.status(503).json({ error: 'VAPID keys are not configured on the server' });
  }

  const { data: platformConfig } = await client.rpc('get_public_platform_config');
  if (
    eventType !== 'security_alert' &&
    platformConfig &&
    platformConfig.push_notifications_enabled === false
  ) {
    return res.status(200).json({ sent: 0, disabledByAdmin: true });
  }

  const { data: targets, error: targetError } = await client.rpc('get_authorized_push_targets', {
    p_event_type: eventType,
    p_progressor_id: progressorId ?? null,
  });

  if (targetError) {
    await recordPushApiTelemetry('error', 403, Date.now() - startedAt, requestId, 'target_lookup_denied');
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/push/send', service: 'push-send', event: 'unauthorized_or_failed_lookup', requestId, userId: user.id, status: 403, durationMs: Date.now() - startedAt }));
    return res.status(403).json({ error: 'Not authorized to send this notification' });
  }

  const dedupCheck = await isDuplicateEventDistributed(
    user.id,
    eventType,
    progressorId,
    Boolean(badgeEarned),
    client
  );
  if (dedupCheck.unavailable) {
    return res.status(503).json({ error: 'Notification deduplication service temporarily unavailable' });
  }
  if (dedupCheck.duplicate) {
    return res.status(200).json({ sent: 0, deduplicated: true });
  }

  const rawSubscriptions = Array.isArray(targets) ? targets : [];
  if (rawSubscriptions.length === 0) {
    return res.status(200).json({ sent: 0, expiredRemoved: 0 });
  }

  // Deduplicate endpoints within batch and enforce bounded batch cap
  const seenEndpoints = new Set<string>();
  const subscriptions: any[] = [];
  for (const sub of rawSubscriptions) {
    if (typeof sub?.endpoint === 'string' && !seenEndpoints.has(sub.endpoint)) {
      seenEndpoints.add(sub.endpoint);
      subscriptions.push(sub);
      if (subscriptions.length >= PUSH_MAX_BATCH) break;
    }
  }

  let sent = 0;
  let failed = 0;
  let expiredRemoved = 0;

  await runWithConcurrency(subscriptions, PUSH_CONCURRENCY, async (sub: any) => {
    if (!isValidPushEndpoint(sub.endpoint)) {
      failed += 1;
      return;
    }

    const payload = buildNotificationPayload(
      eventType,
      sub.recipient_role,
      progressorId,
      Boolean(badgeEarned)
    );

    let delivered = false;
    let expired = false;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0 && Date.now() - startedAt > PUSH_BATCH_DEADLINE_MS) {
        break;
      }

      try {
        const encryptedBody = encryptWebPushPayload(
          JSON.stringify(payload),
          sub.p256dh,
          sub.auth
        );
        const vapidAuth = buildVapidAuthHeader(
          sub.endpoint,
          vapidSubject,
          vapidPublicKey,
          vapidPrivateKey
        );

        const pushRes = await fetch(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: vapidAuth,
            'Content-Type': 'application/octet-stream',
            'Content-Encoding': 'aes128gcm',
            TTL: '86400',
            Urgency: 'normal',
          },
          body: new Uint8Array(encryptedBody),
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        });

        if (pushRes.status === 404 || pushRes.status === 410) {
          const { data: pruned } = await client.rpc('prune_expired_push_subscription', {
            p_subscription_id: sub.subscription_id,
            p_endpoint: sub.endpoint,
          });
          if (pruned) expiredRemoved += 1;
          expired = true;
          break;
        }

        if (pushRes.ok) {
          delivered = true;
          break;
        }

        const isTransient = pushRes.status === 429 || pushRes.status >= 500;
        if (!isTransient || attempt === 1) {
          break;
        }
        const delayMs = 200 + Math.floor(Math.random() * 150);
        await new Promise((r) => setTimeout(r, delayMs));
      } catch {
        if (attempt === 1) {
          break;
        }
        const delayMs = 200 + Math.floor(Math.random() * 150);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    if (delivered) {
      sent += 1;
    } else if (!expired) {
      failed += 1;
    } else {
      failed += 1;
    }
  });

  try {
    await client.rpc('record_push_delivery_log', {
      p_event_type: eventType,
      p_target_role: null,
      p_total_targets: subscriptions.length,
      p_sent_count: sent,
      p_failed_count: failed,
      p_expired_removed_count: expiredRemoved,
    });
  } catch {
    // Non-fatal push telemetry log failure
  }

  await recordPushApiTelemetry(
    failed > 0 && sent === 0 ? 'error' : 'success',
    200,
    Date.now() - startedAt,
    requestId,
    failed > 0 && sent === 0 ? 'all_push_targets_failed' : undefined
  );

  console.info(
    JSON.stringify({
      ts: new Date().toISOString(),
      endpoint: '/api/push/send',
      service: 'push-send',
      event: 'dispatched',
      requestId,
      eventType,
      status: 200,
      durationMs: Date.now() - startedAt,
      sent,
      failed,
      expiredRemoved,
    })
  );

  return res.status(200).json({ sent, failed, expiredRemoved });
}
