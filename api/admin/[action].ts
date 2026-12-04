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
const RATE_LIMIT_MAX_REQUESTS = 120;
const AUTH_TIMEOUT_MS = 5000;
const PUSH_TIMEOUT_MS = 8000;
const PUSH_CONCURRENCY = 8;
const PUSH_MAX_BATCH = 250;
const PUSH_BATCH_DEADLINE_MS = 18000;

const memoryRateLimitStore = new Map<string, { count: number; resetAt: number }>();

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

async function recordAdminApiTelemetry(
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
      p_service: 'admin',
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

async function checkAdminRateLimit(
  userId: string,
  client: ReturnType<typeof createClient<any>>
): Promise<{ allowed: boolean; count: number; retryAfterSec: number; unavailable?: boolean }> {
  const upstash = await checkUpstashRateLimit(`rl:admin:user:${userId}`);
  if (upstash) return upstash;
  try {
    const { data, error } = await client.rpc('consume_api_rate_limit', {
      p_endpoint: 'admin',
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
  return checkMemoryRateLimit(`admin:${userId}`);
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

function getActionFromReq(req: any): string {
  const qAction = req.query?.action;
  if (typeof qAction === 'string' && qAction.trim()) {
    return qAction.trim().toLowerCase();
  }
  if (Array.isArray(qAction) && typeof qAction[0] === 'string') {
    return qAction[0].trim().toLowerCase();
  }
  if (typeof req.url === 'string') {
    const cleanPath = req.url.split('?')[0].replace(/\/+$/, '');
    const parts = cleanPath.split('/');
    return (parts[parts.length - 1] || '').toLowerCase();
  }
  return '';
}

function getTokenAal(token: string): string {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload?.aal === 'string' ? payload.aal : 'aal1';
  } catch {
    return 'aal1';
  }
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

function buildVapidAuthHeader(
  endpoint: string,
  subject: string,
  vapidPublicKey: string,
  vapidPrivateKey: string
): string {
  const pubBuf = Buffer.from(vapidPublicKey, 'base64url');
  const privBuf = Buffer.from(vapidPrivateKey, 'base64url');
  const audience = new URL(endpoint).origin;
  const headerB64 = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })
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

function encryptWebPushPayload(plaintext: string, p256dhBase64Url: string, authBase64Url: string): Buffer {
  const uaPublic = Buffer.from(p256dhBase64Url, 'base64url');
  const authSecret = Buffer.from(authBase64Url, 'base64url');
  const localEcdh = crypto.createECDH('prime256v1');
  localEcdh.generateKeys();
  const asPublic = localEcdh.getPublicKey();
  const ecdhSecret = localEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));
  const paddedPlaintext = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const recordSizeBuf = Buffer.alloc(4);
  recordSizeBuf.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, recordSizeBuf, Buffer.from([asPublic.length]), asPublic, ciphertext, authTag]);
}

function getConfigSummary() {
  return {
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    ttsConfigured: Boolean(process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION),
    vapidConfigured: Boolean(
      (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY) && process.env.VAPID_PRIVATE_KEY
    ),
    upstashConfigured: Boolean(UPSTASH_URL && UPSTASH_TOKEN),
    serviceRoleConfigured: Boolean(serviceRoleKey),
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
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (!cors.allowed) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  const action = getActionFromReq(req);
  if (!action) {
    return res.status(404).json({ error: 'Unknown admin endpoint' });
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

  const limit = await checkAdminRateLimit(user.id, client);
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: `/api/admin/${action}`, service: 'admin', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable' });
  }
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    await recordAdminApiTelemetry('rate_limited', 429, Date.now() - startedAt, requestId);
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: `/api/admin/${action}`, service: 'admin', event: 'rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }

  // Verify admin role server-side via SECURITY DEFINER RPC
  const { data: adminSession, error: adminErr } = await client.rpc('verify_admin_session');
  if (adminErr || !adminSession?.authorized) {
    await client.rpc('admin_record_audit_event', {
      p_action_type: 'access_denied',
      p_status: 'denied',
      p_target_type: 'admin_api',
      p_target_id: action,
      p_metadata: { requestId },
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: `/api/admin/${action}`, service: 'admin', event: 'access_denied', requestId, status: 403, durationMs: Date.now() - startedAt }));
    return res.status(403).json({ error: 'Administrator privileges required' });
  }

  const currentAal = typeof adminSession.aal === 'string' ? adminSession.aal : getTokenAal(token);
  const mfaRequired = Boolean(adminSession.mfa_enforced) && currentAal !== 'aal2';

  if (action === 'session' && req.method === 'GET') {
    return res.status(200).json({
      authorized: true,
      mfaRequired,
      aal: currentAal,
      admin: {
        id: adminSession.id,
        email: adminSession.email,
        fullName: adminSession.full_name,
        role: adminSession.role,
        mfaEnforced: Boolean(adminSession.mfa_enforced),
      },
    });
  }

  if (action === 'auth-event' && req.method === 'POST') {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const eventType = typeof body.actionType === 'string' ? body.actionType : '';
    if (!['admin_login_success', 'admin_logout', 'mfa_enrolled'].includes(eventType)) {
      return res.status(400).json({ error: 'Invalid auth audit action' });
    }
    await client.rpc('admin_record_audit_event', {
      p_action_type: eventType,
      p_status: 'success',
      p_target_type: 'admin',
      p_target_id: String(adminSession.id),
      p_metadata: { aal: currentAal },
    });
    return res.status(200).json({ recorded: true });
  }

  if (mfaRequired) {
    return res.status(403).json({ error: 'MFA verification required for Admin access' });
  }

  // 1. Overview
  if (action === 'overview' && req.method === 'GET') {
    const [{ data: stats, error: statsErr }, { data: config }] = await Promise.all([
      client.rpc('admin_get_overview_stats'),
      client.rpc('get_public_platform_config'),
    ]);
    if (statsErr) {
      return res.status(500).json({ error: 'Failed to load overview metrics' });
    }
    return res.status(200).json({
      ...stats,
      systemSummary: {
        supabase: 'ok',
        ...getConfigSummary(),
        maintenanceMode: Boolean(config?.maintenance_mode),
        pushNotificationsEnabled: config?.push_notifications_enabled ?? true,
      },
    });
  }

  // 2. User Management
  if (action === 'users') {
    if (req.method === 'GET') {
      const role = typeof req.query?.role === 'string' ? req.query.role : 'all';
      const status = typeof req.query?.status === 'string' ? req.query.status : 'all';
      const search = typeof req.query?.search === 'string' ? req.query.search : '';
      const limitNum = Math.min(300, Math.max(1, Number(req.query?.limit) || 100));

      const { data, error } = await client.rpc('admin_list_users', {
        p_role: role,
        p_status: status,
        p_search: search,
        p_limit: limitNum,
      });
      if (error) {
        return res.status(400).json({ error: error.message || 'Failed to list users' });
      }
      return res.status(200).json({ users: Array.isArray(data) ? data : [] });
    }

    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : null;
      if (!body || !['activate', 'deactivate'].includes(body.action)) {
        return res.status(400).json({ error: 'Invalid status update payload' });
      }
      const isActive = body.action === 'activate';
      const { data, error } = await client.rpc('admin_set_account_status', {
        p_role: String(body.role || ''),
        p_target_id: String(body.targetId || ''),
        p_is_active: isActive,
        p_reason: typeof body.reason === 'string' ? body.reason : null,
      });
      if (error) {
        return res.status(400).json({ error: error.message || 'Failed to update account status' });
      }
      return res.status(200).json(data);
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : null;
      if (!body || !['request', 'approve', 'execute'].includes(body.action)) {
        return res.status(400).json({ error: 'Invalid deletion workflow payload' });
      }
      const role = String(body.role || '');
      const targetId = String(body.targetId || '');
      const confirmId = typeof body.confirmId === 'string' ? body.confirmId : null;

      if (body.action === 'execute') {
        const { data: preflight, error: preErr } = await client.rpc('admin_preflight_account_deletion', {
          p_role: role,
          p_target_id: targetId,
          p_confirm_id: confirmId,
        });
        if (preErr) {
          return res.status(400).json({ error: preErr.message || 'Account deletion validation failed' });
        }
        if (preflight?.already_deleted) {
          return res.status(200).json({ success: true, deleted: true, idempotent: true, authAccountRemoved: true });
        }

        const authUid = typeof preflight?.auth_user_id === 'string' ? preflight.auth_user_id : null;
        const dbAlreadyDeleted = Boolean(preflight?.db_already_deleted);

        if (authUid && !serviceRoleKey) {
          return res.status(503).json({
            error: 'Server administration credentials are required to delete authentication accounts. No records were modified.',
          });
        }

        // Step 1: Execute durable DB cleanup + deletion outbox record (unless already completed in an earlier partial run)
        if (!dbAlreadyDeleted) {
          const { error: dbErr } = await client.rpc('admin_manage_account_deletion', {
            p_action: 'execute',
            p_role: role,
            p_target_id: targetId,
            p_confirm_id: confirmId,
          });
          if (dbErr) {
            return res.status(400).json({ error: dbErr.message || 'Account deletion operation failed' });
          }
        }

        // Step 2: Remove Supabase Auth account and finalize outbox job (safe retry if Auth fails transiently)
        let authUserDeleted = false;
        if (authUid) {
          try {
            const adminClient: ServerSupabaseClient = createClient<any>(supabaseUrl, serviceRoleKey, {
              auth: { persistSession: false, autoRefreshToken: false },
            });
            const { error: delAuthErr } = await adminClient.auth.admin.deleteUser(authUid);
            if (delAuthErr) {
              const status = (delAuthErr as { status?: number }).status;
              const msg = String(delAuthErr.message || '').toLowerCase();
              if (status === 404 || msg.includes('not found')) {
                authUserDeleted = true;
              } else {
                await client.rpc('admin_finalize_account_deletion_job', {
                  p_role: role,
                  p_target_id: targetId,
                  p_auth_deleted: false,
                  p_error: 'auth_admin_delete_error',
                });
                console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/admin/users', service: 'admin', event: 'auth_delete_failed', requestId, status: 502, err: 'auth_admin_delete_error' }));
                return res.status(502).json({
                  error: 'Database records removed; authentication account cleanup failed and can be safely retried.',
                  retryable: true,
                });
              }
            } else {
              authUserDeleted = true;
            }
          } catch {
            await client.rpc('admin_finalize_account_deletion_job', {
              p_role: role,
              p_target_id: targetId,
              p_auth_deleted: false,
              p_error: 'auth_delete_exception',
            });
            return res.status(502).json({
              error: 'Authentication deletion request failed; retry execute to complete remaining cleanup.',
              retryable: true,
            });
          }

          await client.rpc('admin_finalize_account_deletion_job', {
            p_role: role,
            p_target_id: targetId,
            p_auth_deleted: true,
            p_error: null,
          });
        }

        console.info(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/admin/users', service: 'admin', event: 'user_deleted', requestId, role, status: 200, durationMs: Date.now() - startedAt }));
        return res.status(200).json({
          success: true,
          deleted: true,
          recoveredFromPartial: dbAlreadyDeleted,
          authAccountRemoved: authUid ? authUserDeleted : null,
        });
      }

      const { data, error } = await client.rpc('admin_manage_account_deletion', {
        p_action: body.action,
        p_role: role,
        p_target_id: targetId,
        p_confirm_id: confirmId,
      });
      if (error) {
        return res.status(400).json({ error: error.message || 'Account deletion operation failed' });
      }

      return res.status(200).json({
        success: Boolean(data?.success ?? true),
        status: data?.status,
        idempotent: Boolean(data?.idempotent),
      });
    }
  }

  // 3. Progress & Activity Monitoring
  if (action === 'activities' && req.method === 'GET') {
    const progressorId = typeof req.query?.progressorId === 'string' ? req.query.progressorId : '';
    const gameId = typeof req.query?.gameId === 'string' ? req.query.gameId : 'all';
    const from = typeof req.query?.from === 'string' && req.query.from ? req.query.from : null;
    const to = typeof req.query?.to === 'string' && req.query.to ? req.query.to : null;
    const limitNum = Math.min(250, Math.max(1, Number(req.query?.limit) || 100));

    const { data, error } = await client.rpc('admin_get_activity_monitoring', {
      p_progressor_id: progressorId,
      p_game_id: gameId,
      p_from: from,
      p_to: to,
      p_limit: limitNum,
    });
    if (error) {
      return res.status(400).json({ error: error.message || 'Failed to load activity monitoring' });
    }
    return res.status(200).json(data);
  }

  // 4. Notification Management & Platform-Wide Announcements
  if (action === 'notifications') {
    if (req.method === 'GET') {
      const { data, error } = await client.rpc('admin_get_notification_stats');
      if (error) {
        return res.status(500).json({ error: 'Failed to load notification statistics' });
      }
      return res.status(200).json(data);
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : null;
      const title = typeof body?.title === 'string' ? body.title.trim() : '';
      const msgBody = typeof body?.body === 'string' ? body.body.trim() : '';
      const targetRole = typeof body?.targetRole === 'string' ? body.targetRole : 'all';

      if (!title || !msgBody || title.length > 120 || msgBody.length > 240) {
        return res.status(400).json({ error: 'Valid announcement title (<=120) and body (<=240) are required' });
      }

      const { data: created, error: createErr } = await client.rpc('admin_create_announcement', {
        p_title: title,
        p_body: msgBody,
        p_target_role: targetRole,
      });

      if (createErr) {
        return res.status(400).json({ error: createErr.message || 'Failed to create announcement' });
      }

      const rawTargets = Array.isArray(created?.targets) ? created.targets : [];
      const seenEndpoints = new Set<string>();
      const targets: any[] = [];
      for (const t of rawTargets) {
        if (typeof t?.endpoint === 'string' && !seenEndpoints.has(t.endpoint)) {
          seenEndpoints.add(t.endpoint);
          targets.push(t);
          if (targets.length >= PUSH_MAX_BATCH) break;
        }
      }

      const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
      const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
      const vapidSubject = (process.env.VAPID_SUBJECT || 'mailto:support@samvidhpsychservices.org').trim();

      const { data: config } = await client.rpc('get_public_platform_config');
      const pushEnabled = config?.push_notifications_enabled ?? true;

      let sent = 0;
      let failed = 0;
      let expiredRemoved = 0;

      if (pushEnabled && vapidPublicKey && vapidPrivateKey && targets.length > 0) {
        await runWithConcurrency(targets, PUSH_CONCURRENCY, async (sub: any) => {
          if (!isValidPushEndpoint(sub.endpoint)) {
            failed += 1;
            return;
          }
          const destUrl =
            sub.recipient_role === 'practitioner'
              ? '/practitioner'
              : sub.recipient_role === 'parent'
                ? '/parent'
                : '/';
          const payload = JSON.stringify({
            title,
            body: msgBody,
            url: destUrl,
            tag: `sv-announcement-${created.announcement_id}`,
          });

          let delivered = false;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            if (attempt > 0 && Date.now() - startedAt > PUSH_BATCH_DEADLINE_MS) {
              break;
            }
            try {
              const encrypted = encryptWebPushPayload(payload, sub.p256dh, sub.auth);
              const vapidAuth = buildVapidAuthHeader(sub.endpoint, vapidSubject, vapidPublicKey, vapidPrivateKey);
              const pushRes = await fetch(sub.endpoint, {
                method: 'POST',
                headers: {
                  Authorization: vapidAuth,
                  'Content-Type': 'application/octet-stream',
                  'Content-Encoding': 'aes128gcm',
                  TTL: '86400',
                  Urgency: 'normal',
                },
                body: new Uint8Array(encrypted),
                signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
              });
              if (pushRes.status === 404 || pushRes.status === 410) {
                const { data: pruned } = await client.rpc('prune_expired_push_subscription', {
                  p_subscription_id: sub.subscription_id,
                  p_endpoint: sub.endpoint,
                });
                if (pruned) expiredRemoved += 1;
                break;
              }
              if (pushRes.ok) {
                delivered = true;
                break;
              }
              const isTransient = pushRes.status === 429 || pushRes.status >= 500;
              if (!isTransient || attempt === 1) break;
              await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 150)));
            } catch {
              if (attempt === 1) break;
              await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 150)));
            }
          }

          if (delivered) sent += 1;
          else failed += 1;
        });

        try {
          await client.rpc('record_push_delivery_log', {
            p_event_type: 'admin_announcement',
            p_target_role: targetRole,
            p_total_targets: targets.length,
            p_sent_count: sent,
            p_failed_count: failed,
            p_expired_removed_count: expiredRemoved,
          });
        } catch {
          // Non-fatal push log error
        }
      }

      console.info(JSON.stringify({
        ts: new Date().toISOString(),
        endpoint: '/api/admin/notifications',
        service: 'admin',
        event: 'announcement_dispatched',
        requestId,
        targetRole,
        status: 200,
        durationMs: Date.now() - startedAt,
        sent,
        failed,
        expiredRemoved,
      }));

      return res.status(200).json({
        announcementId: created?.announcement_id,
        pushEnabled,
        vapidConfigured: Boolean(vapidPublicKey && vapidPrivateKey),
        totalTargets: targets.length,
        sent,
        failed,
        expiredRemoved,
      });
    }
  }

  // 5. System Health
  if (action === 'health' && req.method === 'GET') {
    let supabaseStatus: 'ok' | 'error' = 'error';
    try {
      const resp = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/health`, {
        headers: { apikey: supabaseAnonKey },
        signal: AbortSignal.timeout(3000),
      });
      supabaseStatus = resp.ok ? 'ok' : 'error';
    } catch {
      supabaseStatus = 'error';
    }

    const { data: metrics } = await client.rpc('admin_get_system_health_metrics');
    const geminiCalls = Number(metrics?.geminiCalls24h ?? 0);
    const geminiErrors = Number(metrics?.geminiErrors24h ?? 0);
    const ttsCalls = Number(metrics?.ttsCalls24h ?? 0);
    const ttsErrors = Number(metrics?.ttsErrors24h ?? 0);

    return res.status(200).json({
      supabase: supabaseStatus,
      ...getConfigSummary(),
      metrics: metrics || null,
      externalBillingConnected: false,
      geminiUsageStatus: `${geminiCalls} calls (${geminiErrors} errors) recorded in last 24h · Cloud billing quota: Unavailable (no billing API connected)`,
      azureTtsUsageStatus: `${ttsCalls} calls (${ttsErrors} errors) recorded in last 24h · Azure billing quota: Unavailable (no billing API connected)`,
    });
  }

  // 6. Audit Logs (Read-only)
  if (action === 'audit-logs' && req.method === 'GET') {
    const source = req.query?.source === 'security' ? 'security' : 'admin';
    const status = typeof req.query?.status === 'string' ? req.query.status : 'all';
    const limitNum = Math.min(300, Math.max(1, Number(req.query?.limit) || 100));

    const { data, error } = await client.rpc('admin_get_audit_logs', {
      p_source: source,
      p_status: status,
      p_limit: limitNum,
    });
    if (error) {
      return res.status(400).json({ error: error.message || 'Failed to load audit logs' });
    }
    return res.status(200).json({ logs: Array.isArray(data) ? data : [] });
  }

  // 7. Platform Settings
  if (action === 'settings') {
    if (req.method === 'GET') {
      const { data: config, error } = await client.rpc('get_public_platform_config');
      if (error) {
        return res.status(500).json({ error: 'Failed to load platform settings' });
      }
      return res.status(200).json({
        ...config,
        mfa_enforced: Boolean(adminSession.mfa_enforced),
      });
    }

    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : null;
      if (!body || typeof body.maintenanceMode !== 'boolean' || typeof body.pushNotificationsEnabled !== 'boolean') {
        return res.status(400).json({ error: 'Invalid settings payload' });
      }
      const enabledGames = Array.isArray(body.enabledGames) ? body.enabledGames.map(String) : [];
      const { data, error } = await client.rpc('admin_update_platform_settings', {
        p_maintenance_mode: body.maintenanceMode,
        p_maintenance_message: typeof body.maintenanceMessage === 'string' ? body.maintenanceMessage : '',
        p_push_notifications_enabled: body.pushNotificationsEnabled,
        p_enabled_games: enabledGames,
        p_mfa_enforced: typeof body.mfaEnforced === 'boolean' ? body.mfaEnforced : null,
      });
      if (error) {
        return res.status(400).json({ error: error.message || 'Failed to update settings' });
      }
      return res.status(200).json({
        ...data,
        mfa_enforced: typeof body.mfaEnforced === 'boolean' ? body.mfaEnforced : Boolean(adminSession.mfa_enforced),
      });
    }
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  return res.status(405).json({ error: 'Method or action not allowed' });
}
