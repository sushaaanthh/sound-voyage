import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateStagingEnvironment } from './integration/staging-guard.ts';

process.env.APP_ORIGIN = 'https://sound-voyage-app.vercel.app';
process.env.VITE_DB_URL = 'https://test-project.supabase.co';
process.env.VITE_DB_ANON_KEY = 'test-anon-key';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.AZURE_SPEECH_KEY = 'test-azure-key';
process.env.AZURE_SPEECH_REGION = 'centralindia';

const vapidKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const vapidJwk = vapidKeys.privateKey.export({ format: 'jwk' });
const vapidPubUncompressed = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(vapidJwk.x!, 'base64url'),
  Buffer.from(vapidJwk.y!, 'base64url'),
]);
process.env.VAPID_PUBLIC_KEY = vapidPubUncompressed.toString('base64url');
process.env.VAPID_PRIVATE_KEY = Buffer.from(vapidJwk.d!, 'base64url').toString('base64url');
process.env.VAPID_SUBJECT = 'mailto:security@samvidhpsychservices.org';

const { default: adminHandler } = await import('../api/admin/[action].ts');
const { default: ttsHandler } = await import('../api/tts.ts');

function makeJwt(payload: Record<string, unknown>): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${hdr}.${body}.sig`;
}

function createMockRes() {
  const headers: Record<string, string> = {};
  return {
    statusCode: 200,
    headers,
    body: undefined as any,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(obj: any) {
      this.body = obj;
      return this;
    },
    send(val: any) {
      this.body = val;
      return this;
    },
  };
}

function jsonFetchResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Admin API rejects unauthenticated requests with 401', async () => {
  const req = {
    method: 'GET',
    query: { action: 'session' },
    url: '/api/admin/session',
    headers: { origin: 'https://sound-voyage-app.vercel.app' },
  };
  const res = createMockRes();
  await adminHandler(req, res);
  assert.equal(res.statusCode, 401);
});

test('Admin API rejects non-admin roles (Practitioner/Parent/Progressor) with 403 and logs audit event', async () => {
  const origFetch = globalThis.fetch;
  const auditCalls: any[] = [];
  const token = makeJwt({ sub: 'user-prac-1', role: 'authenticated', aal: 'aal1' });

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'user-prac-1', email: 'prac@example.com' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/verify_admin_session')) {
      return jsonFetchResponse({ authorized: false, reason: 'not_admin' });
    }
    if (url.includes('/rpc/admin_record_audit_event')) {
      auditCalls.push(JSON.parse(String(init?.body || '{}')));
      return jsonFetchResponse(null);
    }
    return jsonFetchResponse({ error: 'unexpected fetch' }, 500);
  };

  try {
    const req = {
      method: 'GET',
      query: { action: 'overview' },
      url: '/api/admin/overview',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${token}`,
      },
    };
    const res = createMockRes();
    await adminHandler(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].p_action_type, 'access_denied');
    assert.equal(auditCalls[0].p_status, 'denied');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Admin API enforces aal2 MFA before allowing protected data modules', async () => {
  const origFetch = globalThis.fetch;
  const aal1Token = makeJwt({ sub: 'admin-1', role: 'authenticated', aal: 'aal1' });

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'admin-1', email: 'sushanthsapare@gmail.com' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/verify_admin_session')) {
      return jsonFetchResponse({
        authorized: true,
        id: 'adm-uuid-1',
        email: 'sushanthsapare@gmail.com',
        full_name: 'Sushanth Sapare',
        role: 'admin',
        mfa_enforced: true,
      });
    }
    return jsonFetchResponse({ error: 'unexpected fetch' }, 500);
  };

  try {
    // 1. session probe succeeds with mfaRequired = true
    const sessionReq = {
      method: 'GET',
      query: { action: 'session' },
      url: '/api/admin/session',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${aal1Token}`,
      },
    };
    const sessionRes = createMockRes();
    await adminHandler(sessionReq, sessionRes);
    assert.equal(sessionRes.statusCode, 200);
    assert.equal(sessionRes.body.authorized, true);
    assert.equal(sessionRes.body.mfaRequired, true);

    // 2. data endpoint is blocked with 403 while aal1
    const overviewReq = {
      method: 'GET',
      query: { action: 'overview' },
      url: '/api/admin/overview',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${aal1Token}`,
      },
    };
    const overviewRes = createMockRes();
    await adminHandler(overviewReq, overviewRes);
    assert.equal(overviewRes.statusCode, 403);
    assert.match(overviewRes.body.error, /MFA verification required/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Admin API handles overview, users, announcements (with 410 pruning), health, audit logs & settings at aal2', async () => {
  const origFetch = globalThis.fetch;
  const aal2Token = makeJwt({ sub: 'admin-1', role: 'authenticated', aal: 'aal2' });

  const devEcdh = crypto.createECDH('prime256v1');
  devEcdh.generateKeys();
  const p256dh = devEcdh.getPublicKey().toString('base64url');
  const auth = crypto.randomBytes(16).toString('base64url');

  const prunedIds: string[] = [];
  const loggedDeliveries: any[] = [];

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'admin-1', email: 'sushanthsapare@gmail.com' });
    }
    if (url.includes('/auth/v1/health')) {
      return jsonFetchResponse({ status: 'ok' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/verify_admin_session')) {
      return jsonFetchResponse({
        authorized: true,
        id: 'adm-uuid-1',
        email: 'sushanthsapare@gmail.com',
        full_name: 'Sushanth Sapare',
        role: 'admin',
        mfa_enforced: true,
      });
    }
    if (url.includes('/rpc/admin_get_overview_stats')) {
      return jsonFetchResponse({
        totalProgressors: 12,
        totalPractitioners: 3,
        totalParents: 7,
        totalRegisteredUsers: 22,
        activeAccounts: 21,
        inactiveAccounts: 1,
        totalGameSessions: 80,
        completedActivities: 64,
        dailySessions: 5,
        weeklySessions: 25,
        monthlySessions: 80,
        registrationTrends: [],
        activityTrends: [],
        recentRegistrations: [],
        recentAdminEvents: [],
      });
    }
    if (url.includes('/rpc/get_public_platform_config')) {
      return jsonFetchResponse({
        maintenance_mode: false,
        maintenance_message: 'Scheduled maintenance',
        push_notifications_enabled: true,
        enabled_games: ['phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sorter'],
      });
    }
    if (url.includes('/rpc/admin_set_account_status')) {
      const payload = JSON.parse(String(init?.body || '{}'));
      return jsonFetchResponse({ success: true, id: payload.p_target_id, is_active: payload.p_is_active });
    }
    if (url.includes('/rpc/admin_create_announcement')) {
      return jsonFetchResponse({
        announcement_id: 'ann-1',
        targets: [
          {
            subscription_id: 'sub-ok',
            recipient_user_id: 'u1',
            recipient_role: 'parent',
            endpoint: 'https://fcm.googleapis.com/fcm/send/ok-device',
            p256dh,
            auth,
          },
          {
            subscription_id: 'sub-gone',
            recipient_user_id: 'u2',
            recipient_role: 'practitioner',
            endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/expired-device',
            p256dh,
            auth,
          },
        ],
      });
    }
    if (url.startsWith('https://fcm.googleapis.com/')) {
      return new Response('', { status: 201 });
    }
    if (url.startsWith('https://updates.push.services.mozilla.com/')) {
      return new Response('', { status: 410 });
    }
    if (url.includes('/rpc/prune_expired_push_subscription')) {
      const payload = JSON.parse(String(init?.body || '{}'));
      prunedIds.push(payload.p_subscription_id);
      return jsonFetchResponse(true);
    }
    if (url.includes('/rpc/record_push_delivery_log')) {
      loggedDeliveries.push(JSON.parse(String(init?.body || '{}')));
      return jsonFetchResponse(null);
    }
    if (url.includes('/rpc/admin_get_system_health_metrics')) {
      return jsonFetchResponse({
        authFailures24h: 2,
        accessDenials24h: 1,
        clientErrors24h: 0,
        pushFailures24h: 1,
        pushExpired7d: 1,
      });
    }
    if (url.includes('/rpc/admin_update_platform_settings')) {
      const payload = JSON.parse(String(init?.body || '{}'));
      return jsonFetchResponse({
        maintenance_mode: payload.p_maintenance_mode,
        maintenance_message: payload.p_maintenance_message,
        push_notifications_enabled: payload.p_push_notifications_enabled,
        enabled_games: payload.p_enabled_games,
      });
    }
    return jsonFetchResponse({ error: `unhandled mock url: ${url}` }, 500);
  };

  try {
    const authHeaders = {
      origin: 'https://sound-voyage-app.vercel.app',
      authorization: `Bearer ${aal2Token}`,
    };

    // Overview
    const ovRes = createMockRes();
    await adminHandler({ method: 'GET', query: { action: 'overview' }, headers: authHeaders }, ovRes);
    assert.equal(ovRes.statusCode, 200);
    assert.equal(ovRes.body.totalRegisteredUsers, 22);
    assert.equal(ovRes.body.systemSummary.supabase, 'ok');

    // User deactivation
    const statusRes = createMockRes();
    await adminHandler(
      {
        method: 'PATCH',
        query: { action: 'users' },
        headers: authHeaders,
        body: { action: 'deactivate', role: 'parent', targetId: 'parent-1', reason: 'test' },
      },
      statusRes
    );
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.body.is_active, false);

    // Announcement push dispatch + 410 pruning
    const annRes = createMockRes();
    await adminHandler(
      {
        method: 'POST',
        query: { action: 'notifications' },
        headers: authHeaders,
        body: { title: 'Maintenance Window', body: 'Sunday at 02:00 UTC', targetRole: 'all' },
      },
      annRes
    );
    assert.equal(annRes.statusCode, 200);
    assert.equal(annRes.body.totalTargets, 2);
    assert.equal(annRes.body.sent, 1);
    assert.equal(annRes.body.expiredRemoved, 1);
    assert.deepEqual(prunedIds, ['sub-gone']);
    assert.equal(loggedDeliveries.length, 1);

    // System Health
    const healthRes = createMockRes();
    await adminHandler({ method: 'GET', query: { action: 'health' }, headers: authHeaders }, healthRes);
    assert.equal(healthRes.statusCode, 200);
    assert.equal(healthRes.body.supabase, 'ok');
    assert.equal(healthRes.body.metrics.authFailures24h, 2);
    assert.equal(healthRes.body.externalBillingConnected, false);

    // Platform Settings
    const settingsRes = createMockRes();
    await adminHandler(
      {
        method: 'PATCH',
        query: { action: 'settings' },
        headers: authHeaders,
        body: {
          maintenanceMode: true,
          maintenanceMessage: 'Upgrading backend.',
          pushNotificationsEnabled: false,
          enabledGames: ['phoneme-pop'],
        },
      },
      settingsRes
    );
    assert.equal(settingsRes.statusCode, 200);
    assert.equal(settingsRes.body.maintenance_mode, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('api/tts enforces active maintenance mode with HTTP 503', async () => {
  const origFetch = globalThis.fetch;
  const token = makeJwt({ sub: 'user-tts-maint', role: 'authenticated' });

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'user-tts-maint' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/get_public_platform_config')) {
      return jsonFetchResponse([
        {
          maintenance_mode: true,
          maintenance_message: 'Scheduled maintenance underway.',
        },
      ]);
    }
    return jsonFetchResponse({}, 500);
  };

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: { text: 'hello', contentType: 'word' },
    };
    const res = createMockRes();
    await ttsHandler(req, res);
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /Scheduled maintenance underway/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Admin Portal migration & frontend route isolation meet strict security requirements', () => {
  const root = process.cwd();
  const migration = fs.readFileSync(
    path.join(root, 'supabase', 'migrations', '20261129_admin_portal.sql'),
    'utf8'
  );
  const landing = fs.readFileSync(path.join(root, 'src', 'pages', 'LandingPage.tsx'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'src', 'routes.tsx'), 'utf8');

  // Admin table, immutable audit logs, initial provisioning bound only to sushanthsapare@gmail.com
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.admins/i);
  assert.match(migration, /sushanthsapare@gmail\.com/);
  assert.match(migration, /Audit logs are immutable/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.admin_get_activity_monitoring/i);
  assert.match(migration, /AND p\.is_active = true/i);
  assert.match(migration, /AND pa\.is_active = true/i);

  // Public role selector on LandingPage must not expose Admin routes or signup
  assert.doesNotMatch(landing, /\/admin/);
  assert.doesNotMatch(landing, /selectedRole\s*===\s*['"]admin['"]/);

  // Separate Admin routes registered
  assert.match(routes, /path:\s*["']\/admin["']/);
  assert.match(routes, /path:\s*["']\/admin\/dashboard["']/);

  // Final hardening migration enforces non-overwriting provisioning, aal2 DB guard, deletion workflow, dedup & telemetry
  const finalSql = fs.readFileSync(
    path.join(root, 'supabase', 'migrations', '20261129_final_hardening.sql'),
    'utf8'
  );
  assert.match(finalSql, /ON CONFLICT DO NOTHING/i);
  assert.match(finalSql, /already_exists/i);
  assert.match(finalSql, /COALESCE\(auth\.jwt\(\) ->> 'aal', 'aal1'\) = 'aal2'/);
  assert.match(finalSql, /CREATE OR REPLACE FUNCTION public\.admin_preflight_account_deletion/i);
  assert.match(finalSql, /CREATE TABLE IF NOT EXISTS public\.push_dispatch_dedups/i);
  assert.match(finalSql, /CREATE TABLE IF NOT EXISTS public\.api_telemetry_events/i);
});

test('Safe account deletion fails closed without service role key & never leaks auth_user_id', async () => {
  const origFetch = globalThis.fetch;
  const aal2Token = makeJwt({ sub: 'admin-1', role: 'authenticated', aal: 'aal2' });
  let dbDeleteExecuted = false;

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'admin-1', email: 'sushanthsapare@gmail.com' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/verify_admin_session')) {
      return jsonFetchResponse({
        authorized: true,
        id: 'adm-uuid-1',
        email: 'sushanthsapare@gmail.com',
        full_name: 'Sushanth Sapare',
        role: 'admin',
        mfa_enforced: true,
        aal: 'aal2',
      });
    }
    if (url.includes('/rpc/admin_preflight_account_deletion')) {
      return jsonFetchResponse({
        exists: true,
        already_deleted: false,
        eligible: true,
        auth_user_id: 'sensitive-auth-uid-999',
      });
    }
    if (url.includes('/rpc/admin_manage_account_deletion')) {
      dbDeleteExecuted = true;
      return jsonFetchResponse({ success: true, deleted: true });
    }
    return jsonFetchResponse({}, 500);
  };

  try {
    const res = createMockRes();
    await adminHandler(
      {
        method: 'POST',
        query: { action: 'users' },
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          authorization: `Bearer ${aal2Token}`,
        },
        body: { action: 'execute', role: 'parent', targetId: 'parent-1', confirmId: 'parent-1' },
      },
      res
    );
    assert.equal(res.statusCode, 503);
    assert.equal(dbDeleteExecuted, false, 'DB deletion must not execute if Auth user cannot be removed');
    assert.equal(JSON.stringify(res.body).includes('sensitive-auth-uid-999'), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Production shared rate limiting fails closed (503) when Redis and DB limiter are unavailable', async () => {
  const origFetch = globalThis.fetch;
  const origStrict = process.env.ENFORCE_SHARED_RATE_LIMIT;
  process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';
  const token = makeJwt({ sub: 'user-rl-check', role: 'authenticated' });

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'user-rl-check' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ message: 'db down' }, 503);
    }
    return jsonFetchResponse({}, 500);
  };

  try {
    const res = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: { text: 'hello', contentType: 'word' },
      },
      res
    );
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /temporarily unavailable/i);
  } finally {
    globalThis.fetch = origFetch;
    if (origStrict === undefined) delete process.env.ENFORCE_SHARED_RATE_LIMIT;
    else process.env.ENFORCE_SHARED_RATE_LIMIT = origStrict;
  }
});

test('Staging environment guard fails closed on missing, malformed, colliding, or mismatched configs', () => {
  const stagingAnon = makeJwt({ role: 'anon', ref: 'stgproj123' });
  const stagingService = makeJwt({ role: 'service_role', ref: 'stgproj123' });
  const wrongRefService = makeJwt({ role: 'service_role', ref: 'prodproj999' });

  // Missing PRODUCTION_SUPABASE_URL
  assert.throws(
    () =>
      validateStagingEnvironment({
        STAGING_SUPABASE_URL: 'https://stgproj123.supabase.co',
        STAGING_SUPABASE_ANON_KEY: stagingAnon,
        STAGING_SUPABASE_SERVICE_ROLE_KEY: stagingService,
      }),
    /SAFETY ABORT/
  );

  // Malformed or insecure HTTP URL
  assert.throws(
    () =>
      validateStagingEnvironment({
        STAGING_SUPABASE_URL: 'http://stgproj123.supabase.co',
        STAGING_SUPABASE_ANON_KEY: stagingAnon,
        STAGING_SUPABASE_SERVICE_ROLE_KEY: stagingService,
        PRODUCTION_SUPABASE_URL: 'https://prodproj999.supabase.co',
      }),
    /https:\/\//
  );

  // Production / Staging URL collision
  assert.throws(
    () =>
      validateStagingEnvironment({
        STAGING_SUPABASE_URL: 'https://prodproj999.supabase.co',
        STAGING_SUPABASE_ANON_KEY: stagingAnon,
        STAGING_SUPABASE_SERVICE_ROLE_KEY: stagingService,
        PRODUCTION_SUPABASE_URL: 'https://prodproj999.supabase.co',
      }),
    /must never match/
  );

  // Key project ref mismatch
  assert.throws(
    () =>
      validateStagingEnvironment({
        STAGING_SUPABASE_URL: 'https://stgproj123.supabase.co',
        STAGING_SUPABASE_ANON_KEY: stagingAnon,
        STAGING_SUPABASE_SERVICE_ROLE_KEY: wrongRefService,
        PRODUCTION_SUPABASE_URL: 'https://prodproj999.supabase.co',
      }),
    /project ref does not match/
  );

  // Valid isolated staging config passes
  const valid = validateStagingEnvironment({
    STAGING_SUPABASE_URL: 'https://stgproj123.supabase.co',
    STAGING_SUPABASE_ANON_KEY: stagingAnon,
    STAGING_SUPABASE_SERVICE_ROLE_KEY: stagingService,
    PRODUCTION_SUPABASE_URL: 'https://prodproj999.supabase.co',
  });
  assert.equal(valid.stagingProjectRef, 'stgproj123');
});

test('Security remediation migration enforces default Admin MFA, service_role telemetry/preauth, bound push dedup & deletion outbox', () => {
  const root = process.cwd();
  const sql = fs.readFileSync(
    path.join(root, 'supabase', 'migrations', '20261130_security_remediation.sql'),
    'utf8'
  );
  assert.match(sql, /ALTER COLUMN mfa_enforced SET DEFAULT true/i);
  assert.match(sql, /mfa_enforced = true/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.record_api_telemetry_event[\s\S]+FROM PUBLIC, anon, authenticated/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.consume_preauth_rate_limit[\s\S]+FROM PUBLIC, anon, authenticated/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.account_deletion_jobs/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.admin_finalize_account_deletion_job/i);
  assert.match(sql, /owns_progressor_as_practitioner/i);
});

test('Account deletion outbox recovers cleanly when DB was deleted in an earlier partial failure', async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

  // Re-import fresh handler instance with SUPABASE_SERVICE_ROLE_KEY populated
  const { default: adminHandlerWithKey } = await import(`../api/admin/[action].ts?recheck=${Date.now()}`);
  const aal2Token = makeJwt({ sub: 'admin-1', role: 'authenticated', aal: 'aal2' });

  let manageDeleteCalled = false;
  let finalizeCalledWith: any = null;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/user')) {
      return jsonFetchResponse({ id: 'admin-1', email: 'sushanthsapare@gmail.com' });
    }
    if (url.includes('/rpc/consume_api_rate_limit')) {
      return jsonFetchResponse({ allowed: true, count: 1, retry_after_sec: 0 });
    }
    if (url.includes('/rpc/verify_admin_session')) {
      return jsonFetchResponse({
        authorized: true,
        id: 'adm-uuid-1',
        email: 'sushanthsapare@gmail.com',
        full_name: 'Sushanth Sapare',
        role: 'admin',
        mfa_enforced: true,
        aal: 'aal2',
      });
    }
    if (url.includes('/rpc/admin_preflight_account_deletion')) {
      return jsonFetchResponse({
        exists: true,
        already_deleted: false,
        db_already_deleted: true,
        eligible: true,
        auth_user_id: '00000000-0000-4000-8000-000000000777',
      });
    }
    if (url.includes('/rpc/admin_manage_account_deletion')) {
      manageDeleteCalled = true;
      return jsonFetchResponse({});
    }
    if (url.includes('/auth/v1/admin/users/00000000-0000-4000-8000-000000000777')) {
      return jsonFetchResponse({}, 200);
    }
    if (url.includes('/rpc/admin_finalize_account_deletion_job')) {
      finalizeCalledWith = JSON.parse(String(init?.body || '{}'));
      return jsonFetchResponse(null);
    }
    return jsonFetchResponse({}, 500);
  };

  try {
    const res = createMockRes();
    await adminHandlerWithKey(
      {
        method: 'POST',
        query: { action: 'users' },
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          authorization: `Bearer ${aal2Token}`,
        },
        body: { action: 'execute', role: 'parent', targetId: 'parent-1', confirmId: 'parent-1' },
      },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.recoveredFromPartial, true);
    assert.equal(res.body.authAccountRemoved, true);
    assert.equal(manageDeleteCalled, false, 'Should not re-run DB cleanup when outbox already recorded db_already_deleted');
    assert.equal(finalizeCalledWith?.p_auth_deleted, true);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }
});
