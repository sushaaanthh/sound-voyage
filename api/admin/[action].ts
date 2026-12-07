import crypto from 'node:crypto';
import {
  createServiceRoleClient,
  createUserSupabaseClient,
  extractBearerToken,
} from '../_shared/auth.js';
import { getSupabaseConfig, getUpstashConfig, getVapidConfig } from '../_shared/env.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from '../_shared/http.js';
import { dispatchWebPushBatch } from '../_shared/push.js';
import {
  consumeUserRateLimit,
  recordApiTelemetryEvent,
  type MemoryRateLimitEntry,
} from '../_shared/rateLimit.js';

const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_REQUESTS = 120;
const AUTH_TIMEOUT_MS = 5000;
const PUSH_TIMEOUT_MS = 8000;
const PUSH_CONCURRENCY = 8;
const PUSH_MAX_BATCH = 250;
const PUSH_BATCH_DEADLINE_MS = 18000;

const ALLOWED_ANNOUNCEMENT_ROLES = new Set(['all', 'practitioner', 'parent', 'progressor']);
const memoryRateLimitStore = new Map<string, MemoryRateLimitEntry>();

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

function getConfigSummary() {
  const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig();
  const { url: upstashUrl, token: upstashToken } = getUpstashConfig();
  const { publicKey, privateKey } = getVapidConfig();

  return {
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    ttsConfigured: Boolean(process.env.AZURE_SPEECH_KEY?.trim() && process.env.AZURE_SPEECH_REGION?.trim()),
    vapidConfigured: Boolean(publicKey && privateKey),
    upstashConfigured: Boolean(upstashUrl && upstashToken),
    serviceRoleConfigured: Boolean(supabaseUrl && serviceRoleKey),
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
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'GET, POST, PATCH, OPTIONS',
      headers: 'Content-Type, Authorization',
    });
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
  const token = extractBearerToken(req);
  const { url: supabaseUrl, anonKey: supabaseAnonKey, serviceRoleKey } = getSupabaseConfig();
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
    upstashKey: `rl:admin:user:${user.id}`,
    endpointScope: 'admin',
    userId: user.id,
    token,
    maxRequests: RATE_LIMIT_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[ADMIN]',
  });
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: `/api/admin/${action}`, service: 'admin', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable' });
  }
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    await recordApiTelemetryEvent({
      service: 'admin',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
    });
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
    const parsedBody = parseJsonObjectBody(req, { maxBytes: 8 * 1024 });
    if (!parsedBody.ok) {
      return res.status(parsedBody.status).json({ error: parsedBody.error });
    }
    const body = parsedBody.data;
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
      const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      const body = parsedBody.data;
      if (!['activate', 'deactivate'].includes(body.action)) {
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
      const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      const body = parsedBody.data;
      if (!['request', 'approve', 'execute'].includes(body.action)) {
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
            const adminClient = createServiceRoleClient(AUTH_TIMEOUT_MS);
            if (!adminClient) {
              return res.status(503).json({
                error: 'Server administration credentials are required to delete authentication accounts. No records were modified.',
              });
            }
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
      const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      const body = parsedBody.data;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const msgBody = typeof body.body === 'string' ? body.body.trim() : '';
      const targetRole = typeof body.targetRole === 'string' ? body.targetRole.trim().toLowerCase() : 'all';

      if (!title || !msgBody || title.length > 120 || msgBody.length > 240) {
        return res.status(400).json({ error: 'Valid announcement title (<=120) and body (<=240) are required' });
      }
      if (!ALLOWED_ANNOUNCEMENT_ROLES.has(targetRole)) {
        return res.status(400).json({ error: 'Invalid announcement targetRole' });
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

      const { publicKey: vapidPublicKey, privateKey: vapidPrivateKey, subject: vapidSubject } = getVapidConfig();
      const { data: config } = await client.rpc('get_public_platform_config');
      const pushEnabled = config?.push_notifications_enabled ?? true;

      let sent = 0;
      let failed = 0;
      let expiredRemoved = 0;

      if (pushEnabled && vapidPublicKey && vapidPrivateKey && targets.length > 0) {
        const result = await dispatchWebPushBatch({
          targets,
          buildPayload: (sub: any) => ({
            title,
            body: msgBody,
            url:
              sub.recipient_role === 'practitioner'
                ? '/practitioner'
                : sub.recipient_role === 'parent'
                  ? '/parent'
                  : '/',
            tag: `sv-announcement-${created.announcement_id}`,
          }),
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

        sent = result.sent;
        failed = result.failed;
        expiredRemoved = result.expiredRemoved;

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
      const resp = await fetch(`${supabaseUrl}/auth/v1/health`, {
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
      const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      const body = parsedBody.data;
      if (typeof body.maintenanceMode !== 'boolean' || typeof body.pushNotificationsEnabled !== 'boolean') {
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
