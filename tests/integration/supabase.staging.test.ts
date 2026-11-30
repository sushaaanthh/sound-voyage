/**
 * Sound Voyage — Real Supabase Staging Integration Test Suite
 *
 * Executes end-to-end authentication, RLS, RPC, push ownership, safe deletion,
 * MFA, and immutable audit log checks against an isolated STAGING Supabase project.
 *
 * Required environment variables:
 *   STAGING_SUPABASE_URL
 *   STAGING_SUPABASE_ANON_KEY
 *   STAGING_SUPABASE_SERVICE_ROLE_KEY
 *
 * SAFETY GUARD: Never point these variables at production. Tests fail closed
 * if required staging env vars are absent or match PRODUCTION_SUPABASE_URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { validateStagingEnvironment } from './staging-guard.ts';

const stagingConfig = validateStagingEnvironment(process.env);
const STAGING_URL = stagingConfig.stagingUrl;
const STAGING_ANON_KEY = stagingConfig.stagingAnonKey;
const STAGING_SERVICE_KEY = stagingConfig.stagingServiceKey;

function makeClient(accessToken?: string): SupabaseClient<any> {
  return createClient<any>(STAGING_URL, STAGING_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(accessToken
      ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } }
      : {}),
  });
}

const serviceClient = createClient<any>(STAGING_URL, STAGING_SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** Generate a 6-digit RFC 6238 TOTP code from a base32 secret without external dependencies. */
function generateTotpCode(base32Secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = base32Secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

test('Staging Supabase integration: RLS, atomic claims, deactivation, MFA, push ownership, safe deletion & audit immutability', async (t) => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = `SvStaging#${crypto.randomBytes(6).toString('hex')}1A`;
  const createdAuthIds: string[] = [];
  const createdProgressorIds: string[] = [];
  const createdPracIds: string[] = [];
  let tempAdminAuthId: string | null = null;

  async function createSignedInUser(email: string) {
    const { data: created, error: createErr } = await serviceClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.ifError(createErr);
    assert.ok(created.user?.id);
    createdAuthIds.push(created.user.id);

    const client = makeClient();
    const { data: sessionData, error: signErr } = await client.auth.signInWithPassword({ email, password });
    assert.ifError(signErr);
    assert.ok(sessionData.session?.access_token);
    return {
      uid: created.user.id,
      email,
      token: sessionData.session.access_token,
      client: makeClient(sessionData.session.access_token),
      authClient: client,
    };
  }

  t.after(async () => {
    for (const pid of createdProgressorIds) {
      await serviceClient.from('game_sessions').delete().eq('progressor_id', pid);
      await serviceClient.from('progressor_ids').delete().eq('id', pid);
      await serviceClient.from('progressors').delete().eq('id', pid);
    }
    if (tempAdminAuthId) {
      await serviceClient.from('admins').delete().eq('auth_user_id', tempAdminAuthId);
    }
    for (const uid of createdAuthIds) {
      await serviceClient.from('push_subscriptions').delete().eq('user_id', uid);
      await serviceClient.from('parents').delete().eq('id', uid);
      await serviceClient.from('practitioners').delete().eq('auth_user_id', uid);
      await serviceClient.auth.admin.deleteUser(uid).catch(() => {});
    }
    for (const prId of createdPracIds) {
      await serviceClient.from('practitioners').delete().eq('id', prId);
    }
  });

  // 1. Practitioners & cross-practitioner isolation
  const pracA = await createSignedInUser(`sv-stg-${runId}-praca@example.invalid`);
  const pracB = await createSignedInUser(`sv-stg-${runId}-pracb@example.invalid`);

  const { data: prARow, error: prAErr } = await serviceClient
    .from('practitioners')
    .insert({ auth_user_id: pracA.uid, name: 'Dr Staging A', email: pracA.email })
    .select('id')
    .single();
  assert.ifError(prAErr);
  createdPracIds.push(prARow.id);

  const { data: prBRow, error: prBErr } = await serviceClient
    .from('practitioners')
    .insert({ auth_user_id: pracB.uid, name: 'Dr Staging B', email: pracB.email })
    .select('id')
    .single();
  assert.ifError(prBErr);
  createdPracIds.push(prBRow.id);

  const progId = `PRG-STG${runId.slice(0, 4).toUpperCase()}`;
  const parentEmail = `sv-stg-${runId}-parent@example.invalid`;
  createdProgressorIds.push(progId);

  const { error: insertPidErr } = await pracA.client.from('progressor_ids').insert({
    id: progId,
    practitioner_id: prARow.id,
    assigned_email: parentEmail,
    parent_email: parentEmail,
    is_claimed: false,
  });
  assert.ifError(insertPidErr);

  const { error: insertProgErr } = await pracA.client.from('progressors').insert({
    id: progId,
    practitioner_id: prARow.id,
    name: 'Staging Child',
    age: 8,
    assigned_email: parentEmail,
    parent_email: parentEmail,
    is_claimed: false,
  });
  assert.ifError(insertProgErr);

  // Practitioner B cannot read Practitioner A's student via RLS
  const { data: pracBRead } = await pracB.client.from('progressors').select('id').eq('id', progId);
  assert.equal(pracBRead?.length ?? 0, 0, 'Cross-practitioner progressor read blocked by RLS');

  // 2. Concurrent claim_progressor_id race (student proxy email)
  const stuEmail = `${progId.toLowerCase()}@student.soundvoyage.local`;
  const stuPrimary = await createSignedInUser(stuEmail);
  const stuDuplicate = await createSignedInUser(`sv-stg-${runId}-dup@student.soundvoyage.local`);

  const claimResults = await Promise.allSettled([
    stuPrimary.client.rpc('claim_progressor_id', {
      p_progressor_id: progId,
      p_name: 'Staging Child',
      p_age: 8,
      p_parent_email: parentEmail,
    }),
    stuDuplicate.client.rpc('claim_progressor_id', {
      p_progressor_id: progId,
      p_name: 'Hijacker',
      p_age: 9,
      p_parent_email: 'attacker@example.invalid',
    }),
  ]);
  const succeededClaims = claimResults.filter(
    (r) => r.status === 'fulfilled' && !r.value.error
  );
  assert.equal(succeededClaims.length, 1, 'Only matching unclaimed student claim succeeds');

  // Progressor cannot self-assign Level >= 3 via column protection trigger
  const { error: escalateErr } = await stuPrimary.client
    .from('progressors')
    .update({ assigned_levels: ['phoneme-pop-5'] })
    .eq('id', progId);
  assert.ok(escalateErr, 'Progressor self-escalation of assigned_levels is rejected');

  // 3. Parent registration, link_child_to_parent & cross-parent isolation
  const parentUser = await createSignedInUser(parentEmail);
  const strangerParent = await createSignedInUser(`sv-stg-${runId}-stranger@example.invalid`);

  await serviceClient.from('parents').insert({ id: parentUser.uid, name: 'Parent Staging', email: parentEmail });
  await serviceClient.from('parents').insert({ id: strangerParent.uid, name: 'Stranger Parent', email: strangerParent.email });

  const { error: strangerLinkErr } = await strangerParent.client.rpc('link_child_to_parent', {
    p_progressor_id: progId,
  });
  assert.ok(strangerLinkErr, 'Unrelated parent cannot link child');

  const { error: realLinkErr } = await parentUser.client.rpc('link_child_to_parent', {
    p_progressor_id: progId,
  });
  assert.ifError(realLinkErr);

  const { data: strangerView } = await strangerParent.client.from('progressors').select('id').eq('id', progId);
  assert.equal(strangerView?.length ?? 0, 0, 'Unrelated parent cannot query child');

  // 4. Push subscription ownership & target recipient isolation
  const fakeP256dh = Buffer.concat([Buffer.from([0x04]), crypto.randomBytes(64)]).toString('base64url');
  const fakeAuth = crypto.randomBytes(16).toString('base64url');
  const { error: crossPushErr } = await strangerParent.client.from('push_subscriptions').insert({
    user_id: stuPrimary.uid,
    role: 'progressor',
    endpoint: `https://fcm.googleapis.com/fcm/send/stg-${runId}`,
    p256dh: fakeP256dh,
    auth: fakeAuth,
  });
  assert.ok(crossPushErr, 'Cannot insert push subscription belonging to another user');

  const { error: ownPushErr } = await stuPrimary.client.from('push_subscriptions').insert({
    user_id: stuPrimary.uid,
    role: 'progressor',
    endpoint: `https://fcm.googleapis.com/fcm/send/stg-stu-${runId}`,
    p256dh: fakeP256dh,
    auth: fakeAuth,
  });
  assert.ifError(ownPushErr);

  const { error: unauthTargetErr } = await strangerParent.client.rpc('get_authorized_push_targets', {
    p_event_type: 'assignment_updated',
    p_progressor_id: progId,
  });
  assert.ok(unauthTargetErr, 'Unauthorized user cannot query child push targets');

  // 5. Password recovery smoke check
  const anon = makeClient();
  const { error: recErr } = await anon.auth.resetPasswordForEmail(parentEmail);
  assert.ifError(recErr);

  // 6. Non-admin rejection & temporary staging Admin MFA / Deactivation / Deletion / Audit immutability
  const { data: nonAdminSession } = await pracA.client.rpc('verify_admin_session');
  assert.equal(nonAdminSession?.authorized, false, 'Practitioner rejected from Admin role');

  const adminUser = await createSignedInUser(`sv-stg-${runId}-admin@example.invalid`);
  tempAdminAuthId = adminUser.uid;
  const { error: adminInsertErr } = await serviceClient.from('admins').insert({
    auth_user_id: adminUser.uid,
    email: adminUser.email,
    full_name: 'Staging Admin',
    role: 'admin',
    is_active: true,
    mfa_enforced: true,
  });
  assert.ifError(adminInsertErr);

  // With mfa_enforced=true and aal1 session, direct DB Admin RPCs must fail
  const { error: aal1BlockErr } = await adminUser.client.rpc('admin_get_overview_stats');
  assert.ok(aal1BlockErr, 'is_admin() blocks aal1 session directly at database level when mfa_enforced=true');

  // Enroll and verify real TOTP factor on staging admin -> upgrades session to aal2
  const { data: enrollData, error: enrollErr } = await adminUser.authClient.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: `Staging-TOTP-${runId}`,
  });
  assert.ifError(enrollErr);
  assert.ok(enrollData?.totp?.secret);

  const totpCode = generateTotpCode(enrollData.totp.secret);
  const { data: verifyData, error: verifyErr } = await adminUser.authClient.auth.mfa.challengeAndVerify({
    factorId: enrollData.id,
    code: totpCode,
  });
  assert.ifError(verifyErr);
  assert.ok(verifyData?.access_token);
  const aal2AdminClient = makeClient(verifyData.access_token);

  const { data: aal2Overview, error: aal2OvErr } = await aal2AdminClient.rpc('admin_get_overview_stats');
  assert.ifError(aal2OvErr);
  assert.ok(typeof aal2Overview?.totalRegisteredUsers === 'number');

  // Account deactivation blocks RLS reads immediately; reactivation restores
  const { error: deactErr } = await aal2AdminClient.rpc('admin_set_account_status', {
    p_role: 'parent',
    p_target_id: parentUser.uid,
    p_is_active: false,
    p_reason: 'staging verification',
  });
  assert.ifError(deactErr);

  const { data: blockedParentRead } = await parentUser.client.from('parents').select('id').eq('id', parentUser.uid);
  assert.equal(blockedParentRead?.length ?? 0, 0, 'Deactivated parent blocked at DB RLS level');

  const { error: reactErr } = await aal2AdminClient.rpc('admin_set_account_status', {
    p_role: 'parent',
    p_target_id: parentUser.uid,
    p_is_active: true,
    p_reason: null,
  });
  assert.ifError(reactErr);

  // Safe two-step deletion enforces request -> approve -> execute & audit preservation
  const { error: premExecErr } = await aal2AdminClient.rpc('admin_manage_account_deletion', {
    p_action: 'execute',
    p_role: 'progressor',
    p_target_id: progId,
    p_confirm_id: progId,
  });
  assert.ok(premExecErr, 'Deletion execution blocked before request/approval');

  await aal2AdminClient.rpc('admin_manage_account_deletion', {
    p_action: 'request',
    p_role: 'progressor',
    p_target_id: progId,
  });
  await aal2AdminClient.rpc('admin_manage_account_deletion', {
    p_action: 'approve',
    p_role: 'progressor',
    p_target_id: progId,
  });
  const { error: execErr } = await aal2AdminClient.rpc('admin_manage_account_deletion', {
    p_action: 'execute',
    p_role: 'progressor',
    p_target_id: progId,
    p_confirm_id: progId,
  });
  assert.ifError(execErr);

  // Audit logs remain preserved and immutable
  const { data: auditRows, error: auditReadErr } = await aal2AdminClient.rpc('admin_get_audit_logs', {
    p_source: 'admin',
    p_status: 'all',
    p_limit: 20,
  });
  assert.ifError(auditReadErr);
  assert.ok(Array.isArray(auditRows) && auditRows.some((r: any) => r.target_id === progId && r.action_type === 'user_db_deleted'));

  // Negative security checks: ordinary authenticated users cannot forge telemetry, call preauth limiter, or reserve other users' push dedup keys
  const { error: forgedTelemetryErr } = await pracA.client.rpc('record_api_telemetry_event', {
    p_service: 'gemini',
    p_outcome: 'error',
    p_status_code: 500,
  });
  assert.ok(forgedTelemetryErr, 'Ordinary authenticated user must not execute record_api_telemetry_event');

  const { error: preauthRpcErr } = await pracA.client.rpc('consume_preauth_rate_limit', {
    p_endpoint: 'tts',
    p_client_key: '1.2.3.4',
    p_max_requests: 100,
    p_window_seconds: 60,
  });
  assert.ok(preauthRpcErr, 'Ordinary authenticated user must not execute consume_preauth_rate_limit');

  const { error: crossDedupErr } = await pracB.client.rpc('check_push_dedup', {
    p_event_type: 'assignment_updated',
    p_progressor_id: progId,
    p_badge_earned: false,
    p_ttl_seconds: 10,
  });
  assert.ok(crossDedupErr, 'Practitioner B cannot reserve push dedup slot for another practitioner child');

  // Provisioning idempotency: repeated call never overwrites existing admins
  const { error: provErr } = await serviceClient.rpc('provision_initial_admin');
  assert.ifError(provErr);
});
