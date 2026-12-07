import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

process.env.APP_ORIGIN = 'https://sound-voyage-app.vercel.app';
process.env.VITE_DB_URL = 'https://test-project.supabase.co';
process.env.VITE_DB_ANON_KEY = 'test-anon-key';

const vapidKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const vapidJwk = vapidKeys.privateKey.export({ format: 'jwk' });
const vapidPubUncompressed = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(vapidJwk.x!, 'base64url'),
  Buffer.from(vapidJwk.y!, 'base64url'),
]);
const VAPID_PUBLIC = vapidPubUncompressed.toString('base64url');
const VAPID_PRIVATE = Buffer.from(vapidJwk.d!, 'base64url').toString('base64url');

process.env.VAPID_PUBLIC_KEY = VAPID_PUBLIC;
process.env.VAPID_PRIVATE_KEY = VAPID_PRIVATE;
process.env.VAPID_SUBJECT = 'mailto:security@samvidhpsychservices.org';

const { default: sendHandler, buildVapidAuthHeader, encryptWebPushPayload } = await import('../api/push/send.ts');
const { default: subscribeHandler, isValidPushEndpoint } = await import('../api/push/subscribe.ts');
const { default: vapidKeyHandler } = await import('../api/push/vapid-public-key.ts');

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

test('RFC 8292 VAPID ES256 signature and RFC 8291 aes128gcm encryption round-trip decrypt cleanly', () => {
  const endpoint = 'https://fcm.googleapis.com/fcm/send/test-device-1';
  const authHdr = buildVapidAuthHeader(endpoint, 'mailto:test@example.com', VAPID_PUBLIC, VAPID_PRIVATE);
  assert.ok(authHdr.startsWith('vapid t='));

  const jwt = authHdr.slice('vapid t='.length, authHdr.indexOf(', k='));
  const [hdrB64, payB64, sigB64] = jwt.split('.');
  const verified = crypto.verify(
    'sha256',
    Buffer.from(`${hdrB64}.${payB64}`, 'utf8'),
    { key: vapidKeys.publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(sigB64, 'base64url')
  );
  assert.equal(verified, true, 'VAPID JWT signature verifies with EC P-256 public key');

  const payloadClaims = JSON.parse(Buffer.from(payB64, 'base64url').toString('utf8'));
  assert.equal(payloadClaims.aud, 'https://fcm.googleapis.com');

  // Simulate subscriber ECDH P-256 device keys and decrypt RFC 8291 aes128gcm packet
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const uaPub = uaEcdh.getPublicKey();
  const authSecret = crypto.randomBytes(16);

  const message = JSON.stringify({
    title: 'New Sound Voyage Activity',
    body: 'Your practitioner assigned a new level for your voyage!',
    url: '/progressor/PRG-123',
    tag: 'sv-assignment-PRG-123',
  });

  const packet = encryptWebPushPayload(message, uaPub.toString('base64url'), authSecret.toString('base64url'));
  const salt = packet.subarray(0, 16);
  const idlen = packet[20];
  const asPublic = packet.subarray(21, 21 + idlen);
  const ciphertextAndTag = packet.subarray(21 + idlen);
  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);

  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPub, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(padded[padded.length - 1], 0x02);
  const decrypted = padded.subarray(0, padded.length - 1).toString('utf8');
  assert.equal(decrypted, message);
});

test('isValidPushEndpoint rejects SSRF/insecure targets and allows HTTPS push services', () => {
  assert.equal(isValidPushEndpoint('http://fcm.googleapis.com/send/1'), false);
  assert.equal(isValidPushEndpoint('https://localhost:8080/push'), false);
  assert.equal(isValidPushEndpoint('https://127.0.0.1/push'), false);
  assert.equal(isValidPushEndpoint('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isValidPushEndpoint('https://10.0.0.5/push'), false);
  assert.equal(isValidPushEndpoint('https://192.168.1.10/push'), false);
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123'), true);
  assert.equal(isValidPushEndpoint('https://web.push.apple.com/QAbcd123'), true);
});

test('Push endpoints enforce auth, multi-device delivery, unauthorized target denial, and expired 410 pruning', async (t) => {
  const originalFetch = globalThis.fetch;
  const JWT_PRAC = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtcHJhYyJ9.sig';
  const JWT_ATTACKER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtZXZpbCJ9.sig';

  const ua1 = crypto.createECDH('prime256v1');
  ua1.generateKeys();
  const ua2 = crypto.createECDH('prime256v1');
  ua2.generateKeys();

  const dev1Sub = {
    subscription_id: 'sub-uuid-1',
    recipient_user_id: 'uid-child-1',
    recipient_role: 'progressor',
    endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
    p256dh: ua1.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
  const dev2ExpiredSub = {
    subscription_id: 'sub-uuid-2',
    recipient_user_id: 'uid-child-1',
    recipient_role: 'progressor',
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/expired-device-2',
    p256dh: ua2.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };

  let prunedSubscriptions: string[] = [];
  let deliveredEndpoints: string[] = [];

  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    const hdrs = new Headers(init?.headers || {});
    const authHeader = hdrs.get('Authorization') || hdrs.get('authorization') || '';

    if (u.includes('/auth/v1/user')) {
      if (authHeader === `Bearer ${JWT_PRAC}`) {
        return new Response(JSON.stringify({ id: 'uid-prac' }), { status: 200 });
      }
      if (authHeader === `Bearer ${JWT_ATTACKER}`) {
        return new Response(JSON.stringify({ id: 'uid-evil' }), { status: 200 });
      }
      return new Response('{}', { status: 401 });
    }

    if (u.includes('/rest/v1/rpc/consume_api_rate_limit')) {
      return new Response(JSON.stringify({ allowed: true, count: 1, retry_after_sec: 60 }), { status: 200 });
    }

    if (u.includes('/rest/v1/rpc/get_authorized_push_targets')) {
      if (authHeader === `Bearer ${JWT_PRAC}`) {
        return new Response(JSON.stringify([dev1Sub, dev2ExpiredSub]), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Unauthorized assignment notification target' }), { status: 403 });
    }

    if (u.includes('/rest/v1/rpc/prune_expired_push_subscription')) {
      const parsed = JSON.parse(String(init?.body || '{}'));
      prunedSubscriptions.push(parsed.p_subscription_id);
      return new Response(JSON.stringify(true), { status: 200 });
    }

    if (u === dev1Sub.endpoint) {
      deliveredEndpoints.push(u);
      return new Response('', { status: 201 });
    }

    if (u === dev2ExpiredSub.endpoint) {
      return new Response('', { status: 410 });
    }

    throw new Error(`Unexpected fetch in push test: ${u}`);
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // 1. VAPID public key endpoint never exposes private key
  const keyRes = createMockRes();
  await vapidKeyHandler({ method: 'GET', headers: { origin: 'https://sound-voyage-app.vercel.app' } }, keyRes);
  assert.equal(keyRes.statusCode, 200);
  assert.equal(keyRes.body.publicKey, VAPID_PUBLIC);
  assert.equal(JSON.stringify(keyRes.body).includes(VAPID_PRIVATE), false);

  // 2. Unauthenticated subscribe/send rejected with 401
  const subUnauth = createMockRes();
  await subscribeHandler(
    { method: 'POST', headers: { origin: 'https://sound-voyage-app.vercel.app' }, body: {} },
    subUnauth
  );
  assert.equal(subUnauth.statusCode, 401);

  // 3. Attacker cannot trigger notification to unrelated child (403)
  const sendForbidden = createMockRes();
  await sendHandler(
    {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${JWT_ATTACKER}`,
        'content-type': 'application/json',
      },
      body: { eventType: 'assignment_updated', progressorId: 'PRG-CHILD1' },
    },
    sendForbidden
  );
  assert.equal(sendForbidden.statusCode, 403);

  // 4. Authorized practitioner delivers to device-1 and automatically prunes 410 device-2
  const sendOk = createMockRes();
  await sendHandler(
    {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${JWT_PRAC}`,
        'content-type': 'application/json',
      },
      body: { eventType: 'assignment_updated', progressorId: 'PRG-CHILD1' },
    },
    sendOk
  );
  assert.equal(sendOk.statusCode, 200);
  assert.equal(sendOk.body.sent, 1);
  assert.equal(sendOk.body.expiredRemoved, 1);
  assert.deepEqual(deliveredEndpoints, [dev1Sub.endpoint]);
  assert.deepEqual(prunedSubscriptions, ['sub-uuid-2']);

  // 5. Duplicate burst within 10s window is deduplicated
  const sendDup = createMockRes();
  await sendHandler(
    {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${JWT_PRAC}`,
        'content-type': 'application/json',
      },
      body: { eventType: 'assignment_updated', progressorId: 'PRG-CHILD1' },
    },
    sendDup
  );
  assert.equal(sendDup.statusCode, 200);
  assert.equal(sendDup.body.deduplicated, true);
});

test('Service worker and password recovery enforce open-redirect and proxy-email safety', () => {
  const root = process.cwd();
  const swSource = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  assert.ok(swSource.includes("addEventListener('push'"));
  assert.ok(swSource.includes("addEventListener('notificationclick'"));
  assert.ok(swSource.includes("!trimmed.startsWith('/') || trimmed.startsWith('//')"));

  const pushSql = fs.readFileSync(path.join(root, 'supabase/migrations/20261129_push_notifications.sql'), 'utf8');
  assert.ok(pushSql.includes('ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY'));
  assert.ok(pushSql.includes('get_authorized_push_targets'));
  assert.ok(pushSql.includes('prune_expired_push_subscription'));

  const landingSrc = fs.readFileSync(path.join(root, 'src/pages/LandingPage.tsx'), 'utf8');
  assert.ok(landingSrc.includes("@student.soundvoyage.local"));
  assert.ok(landingSrc.includes("Forgot Password?"));

  const updatePwdSrc = fs.readFileSync(path.join(root, 'src/pages/UpdatePassword.tsx'), 'utf8');
  assert.ok(updatePwdSrc.includes("searchParams.has('error')"));
  assert.ok(updatePwdSrc.includes("signOut({ scope: 'global' })"));
});

test('Push dispatcher deduplicates endpoints within batch and retries transient 503 once', async (t) => {
  const originalFetch = globalThis.fetch;
  const JWT_PRAC = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtcHJhYy1yZXRyeSJ9.sig';

  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const duplicateEndpoint = 'https://fcm.googleapis.com/fcm/send/retry-device';
  const subRow = {
    subscription_id: 'sub-retry-1',
    recipient_user_id: 'uid-child-1',
    recipient_role: 'progressor',
    endpoint: duplicateEndpoint,
    p256dh: ua.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };

  let pushPosts = 0;

  globalThis.fetch = (async (url: any, _init?: any) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'uid-prac-retry' }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/consume_api_rate_limit')) {
      return new Response(JSON.stringify({ allowed: true, count: 1, retry_after_sec: 60 }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/get_public_platform_config')) {
      return new Response(JSON.stringify({ push_notifications_enabled: true }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/check_push_dedup')) {
      return new Response(JSON.stringify(false), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/get_authorized_push_targets')) {
      // Return duplicate rows for same endpoint to verify per-batch deduplication
      return new Response(JSON.stringify([subRow, { ...subRow, subscription_id: 'sub-retry-dup' }]), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/record_push_delivery_log') || u.includes('/rest/v1/rpc/record_api_telemetry_event')) {
      return new Response('null', { status: 200 });
    }
    if (u === duplicateEndpoint) {
      pushPosts += 1;
      return new Response('', { status: pushPosts === 1 ? 503 : 201 });
    }
    return new Response('{}', { status: 500 });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const res = createMockRes();
  await sendHandler(
    {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${JWT_PRAC}`,
        'content-type': 'application/json',
      },
      body: { eventType: 'assignment_updated', progressorId: 'PRG-RETRY1' },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sent, 1);
  assert.equal(pushPosts, 2, 'Deduplicated duplicate endpoint row and retried once after transient 503');
});

test('Push dispatcher fails closed (503) in production if shared deduplication store is unavailable', async (t) => {
  const originalFetch = globalThis.fetch;
  const origStrict = process.env.ENFORCE_SHARED_RATE_LIMIT;
  process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';
  const JWT_PRAC = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtcHJhYy1kZWR1cCJ9.sig';

  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'uid-prac-dedup' }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/consume_api_rate_limit')) {
      return new Response(JSON.stringify({ allowed: true, count: 1, retry_after_sec: 60 }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/get_public_platform_config')) {
      return new Response(JSON.stringify({ push_notifications_enabled: true }), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/get_authorized_push_targets')) {
      return new Response(JSON.stringify([{ subscription_id: 's1', endpoint: 'https://fcm.googleapis.com/fcm/send/a' }]), { status: 200 });
    }
    if (u.includes('/rest/v1/rpc/check_push_dedup')) {
      return new Response(JSON.stringify({ message: 'db unavailable' }), { status: 503 });
    }
    return new Response('{}', { status: 500 });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (origStrict === undefined) delete process.env.ENFORCE_SHARED_RATE_LIMIT;
    else process.env.ENFORCE_SHARED_RATE_LIMIT = origStrict;
  });

  const res = createMockRes();
  await sendHandler(
    {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: `Bearer ${JWT_PRAC}`,
        'content-type': 'application/json',
      },
      body: { eventType: 'assignment_updated', progressorId: 'PRG-DEDUP1' },
    },
    res
  );

  assert.equal(res.statusCode, 503);
});

test('SSRF push endpoint validator blocks IPv6 private/loopback/mapped/NAT64, obfuscated IPs, credentials, and bad ports', () => {
  const blocked = [
    'http://fcm.googleapis.com/send/1',
    'https://localhost/push',
    'https://sub.localhost/push',
    'https://service.local/push',
    'https://internal-api.internal/push',
    'https://printer.localdomain/push',
    'https://metadata/computeMetadata/v1/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://127.0.0.1/push',
    'https://0.0.0.0/push',
    'https://10.0.0.1/push',
    'https://172.16.0.1/push',
    'https://192.168.1.1/push',
    'https://100.64.0.1/push',
    'https://169.254.169.254/latest/meta-data',
    'https://0x7f000001/push',
    'https://2130706433/push',
    'https://[::1]/push',
    'https://[::]/push',
    'https://[fc00::1]/push',
    'https://[fd12:3456::1]/push',
    'https://[fe80::1]/push',
    'https://[::ffff:127.0.0.1]/push',
    'https://[::ffff:10.0.0.1]/push',
    'https://[::ffff:169.254.169.254]/push',
    'https://[::ffff:7f00:1]/push',
    'https://[64:ff9b::127.0.0.1]/push',
    'https://fcm.googleapis.com:8443/fcm/send/1',
    'https://user:pass@fcm.googleapis.com/fcm/send/1',
    'https://intranet/push',
  ];

  for (const url of blocked) {
    assert.equal(isValidPushEndpoint(url), false, `Expected blocked push endpoint: ${url}`);
  }

  const allowed = [
    'https://fcm.googleapis.com/fcm/send/abc123',
    'https://fcm.googleapis.com:443/fcm/send/abc123',
    'https://updates.push.services.mozilla.com/wpush/v2/token',
    'https://web.push.apple.com/QAbcd123',
  ];

  for (const url of allowed) {
    assert.equal(isValidPushEndpoint(url), true, `Expected allowed push endpoint: ${url}`);
  }
});
