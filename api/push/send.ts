import crypto from 'node:crypto';
import { createUserSupabaseClient, extractBearerToken } from '../_shared/auth.js';
import {
  getSupabaseConfig,
  getUpstashConfig,
  getVapidConfig,
  isProductionStrictRateLimit,
} from '../_shared/env.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from '../_shared/http.js';
import {
  buildVapidAuthHeader,
  dispatchWebPushBatch,
  encryptWebPushPayload,
} from '../_shared/push.js';
import {
  consumeUserRateLimit,
  recordApiTelemetryEvent,
  type MemoryRateLimitEntry,
} from '../_shared/rateLimit.js';
import type { ServerSupabaseClient } from '../_shared/supabase.js';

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

const memoryRateLimitStore = new Map<string, MemoryRateLimitEntry>();
const recentDeduplicationStore = new Map<string, number>();

export { buildVapidAuthHeader, encryptWebPushPayload };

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
  client: ServerSupabaseClient
): Promise<{ duplicate: boolean; unavailable?: boolean }> {
  const dedupKey = `${eventType}:${userId}:${progressorId || 'self'}:${badgeEarned}`;
  const { url: upstashUrl, token: upstashToken } = getUpstashConfig();
  if (upstashUrl && upstashToken) {
    try {
      const resp = await fetch(`${upstashUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${upstashToken}`,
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
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'POST, OPTIONS',
      headers: 'Content-Type, Authorization',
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

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const token = extractBearerToken(req);
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseConfig();
  if (!token || !supabaseUrl || !supabaseAnonKey) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const client = createUserSupabaseClient(token, AUTH_TIMEOUT_MS);
  if (!client) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const { data: { user }, error: userError } = await client.auth.getUser(token);
  if (userError || !user) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await consumeUserRateLimit({
    upstashKey: `rl:push:user:${user.id}`,
    endpointScope: 'push',
    userId: user.id,
    token,
    maxRequests: RATE_LIMIT_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[PUSH]',
  });
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/push/send', service: 'push-send', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    await recordApiTelemetryEvent({
      service: 'push',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/push/send', service: 'push-send', event: 'rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }

  const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
  if (!parsedBody.ok) {
    return res.status(parsedBody.status).json({ error: parsedBody.error });
  }
  const body = parsedBody.data;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unexpected parameter in request body' });
    }
  }

  const { eventType, progressorId, badgeEarned } = body;
  if (typeof eventType !== 'string' || !ALLOWED_EVENTS.has(eventType)) {
    return res.status(400).json({ error: 'Invalid push eventType' });
  }

  if (progressorId !== undefined && (typeof progressorId !== 'string' || progressorId.length > 64)) {
    return res.status(400).json({ error: 'Invalid progressorId' });
  }

  if (badgeEarned !== undefined && typeof badgeEarned !== 'boolean') {
    return res.status(400).json({ error: 'Invalid badgeEarned flag' });
  }

  const { publicKey: vapidPublicKey, privateKey: vapidPrivateKey, subject: vapidSubject } = getVapidConfig();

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
    await recordApiTelemetryEvent({
      service: 'push',
      outcome: 'error',
      statusCode: 403,
      durationMs: Date.now() - startedAt,
      requestId,
      errorCode: 'target_lookup_denied',
    });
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

  const { sent, failed, expiredRemoved } = await dispatchWebPushBatch({
    targets: subscriptions,
    buildPayload: (sub: any) =>
      buildNotificationPayload(eventType, sub.recipient_role, progressorId, Boolean(badgeEarned)),
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
    onPruneExpired: async (sub: any) => {
      const { data: pruned } = await client.rpc('prune_expired_push_subscription', {
        p_subscription_id: sub.subscription_id,
        p_endpoint: sub.endpoint,
      });
      return Boolean(pruned);
    },
    startedAt,
    concurrency: PUSH_CONCURRENCY,
    timeoutMs: PUSH_TIMEOUT_MS,
    deadlineMs: PUSH_BATCH_DEADLINE_MS,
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

  await recordApiTelemetryEvent({
    service: 'push',
    outcome: failed > 0 && sent === 0 ? 'error' : 'success',
    statusCode: 200,
    durationMs: Date.now() - startedAt,
    requestId,
    errorCode: failed > 0 && sent === 0 ? 'all_push_targets_failed' : undefined,
  });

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
