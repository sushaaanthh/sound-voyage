import test from 'node:test';
import assert from 'node:assert/strict';

process.env.APP_ORIGIN = 'https://sound-voyage-app.vercel.app';
process.env.AZURE_SPEECH_REGION = 'centralindia';
process.env.AZURE_SPEECH_KEY = 'test-azure-secret';
process.env.GEMINI_API_KEY = 'test-gemini-secret';
process.env.VITE_DB_URL = 'https://test-project.supabase.co';
process.env.VITE_DB_ANON_KEY = 'test-anon-key';
process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test.local';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-redis-token';

const ttsMod = await import('../api/tts.ts');
const ttsHandler = ttsMod.default;
const { formatSSMLBody } = ttsMod;
const geminiHandler = (await import('../api/gemini.ts')).default;
const healthHandler = (await import('../api/health.ts')).default;
const telemetryHandler = (await import('../api/telemetry.ts')).default;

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
    end() {
      return this;
    },
  };
}

const VALID_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLWFwaS0xIn0.sig';

test('API endpoints enforce CORS, auth, validation, SSML safety, rate limits, and timeouts', async (t) => {
  const originalFetch = globalThis.fetch;
  let redisCount = 0;
  let azureMode: 'ok' | 'timeout' | '503-then-ok' | '500' = 'ok';
  let azureAttempts = 0;
  let supabaseHealthOk = true;

  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes('/auth/v1/health')) {
      return new Response(supabaseHealthOk ? '{}' : 'down', { status: supabaseHealthOk ? 200 : 503 });
    }
    if (u.includes('/auth/v1/user')) {
      const auth = init?.headers?.Authorization || init?.headers?.authorization || '';
      if (auth === `Bearer ${VALID_JWT}`) {
        return new Response(JSON.stringify({ id: 'user-api-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 401 });
    }
    if (u.includes('redis.test.local/pipeline')) {
      redisCount += 1;
      return new Response(JSON.stringify([{ result: redisCount }, { result: 1 }, { result: 30 }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('tts.speech.microsoft.com')) {
      azureAttempts += 1;
      if (azureMode === 'timeout') {
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      if (azureMode === '503-then-ok' && azureAttempts === 1) {
        return new Response('unavailable', { status: 503 });
      }
      if (azureMode === '500') {
        return new Response('secret error', { status: 500 });
      }
      return new Response(Uint8Array.from([73, 68, 51]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }
    throw new Error(`Unexpected fetch in test: ${u}`);
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  await t.test('health endpoint reports 200 when Supabase is healthy and 503 when degraded', async () => {
    supabaseHealthOk = true;
    const resOk = createMockRes();
    await healthHandler({ method: 'GET', headers: {} }, resOk);
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.status, 'ok');
    assert.equal(resOk.body.checks.supabase, 'ok');

    supabaseHealthOk = false;
    const resBad = createMockRes();
    await healthHandler({ method: 'GET', headers: {} }, resBad);
    assert.equal(resBad.statusCode, 503);
    assert.equal(resBad.body.status, 'degraded');
  });

  await t.test('telemetry endpoint accepts sanitized client errors and blocks invalid origins/fields', async () => {
    const resOk = createMockRes();
    await telemetryHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', 'content-type': 'application/json' },
        body: { kind: 'runtime_error', source: 'GameScreen', name: 'TypeError', message: 'oops', route: '/game/sound-pop/1?code=123' },
      },
      resOk
    );
    assert.equal(resOk.statusCode, 202);

    const resCors = createMockRes();
    await telemetryHandler({ method: 'POST', headers: { origin: 'https://evil.example' }, body: {} }, resCors);
    assert.equal(resCors.statusCode, 403);

    const resExtra = createMockRes();
    await telemetryHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', 'content-type': 'application/json' },
        body: { kind: 'runtime_error', message: 'oops', extra: 1 },
      },
      resExtra
    );
    assert.equal(resExtra.statusCode, 400);
  });

  await t.test('TTS formatSSMLBody preserves safe tags and neutralizes SSML/XSS injection', () => {
    const valid = formatSSMLBody(
      'Does the word have the <break time="200ms"/><sub alias="shh">sh</sub><break time="200ms"/> sound?',
      false
    );
    assert.equal(
      valid,
      'Does the word have the <break time="200ms"/><sub alias="shh">sh</sub><break time="200ms"/> sound?'
    );
    const validPhoneme = formatSSMLBody(
      'Where do you hear the <phoneme alphabet="ipa" ph="ʃ">shh</phoneme> sound?',
      false
    );
    assert.equal(
      validPhoneme,
      'Where do you hear the <phoneme alphabet="ipa" ph="ʃ">shh</phoneme> sound?'
    );
    const pronunciationSamples = [
      '<phoneme alphabet="ipa" ph="kɑː">ka</phoneme>',
      '<phoneme alphabet="ipa" ph="wɑː">waa</phoneme>',
      '<phoneme alphabet="ipa" ph="ɑː">aa</phoneme>',
      '<phoneme alphabet="ipa" ph="pɑː">pa</phoneme>',
      '<phoneme alphabet="ipa" ph="ɹɑː">rah</phoneme>',
      '<phoneme alphabet="ipa" ph="ɡɑː">gah</phoneme>',
      '<phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme>',
      '<phoneme alphabet="ipa" ph="mɑː">ma</phoneme>',
      '<phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme>',
      '<phoneme alphabet="ipa" ph="iː">eeh</phoneme>',
      '<phoneme alphabet="ipa" ph="æ">ae</phoneme>',
    ];
    for (const sample of pronunciationSamples) {
      assert.equal(formatSSMLBody(sample, false), sample);
    }
    const phonemeCueCases: Record<string, string> = {
      kuh: '<phoneme alphabet="ipa" ph="kɑː">ka</phoneme>',
      wuh: '<phoneme alphabet="ipa" ph="wɑː">waa</phoneme>',
      aah: '<phoneme alphabet="ipa" ph="ɑː">aa</phoneme>',
      puh: '<phoneme alphabet="ipa" ph="pɑː">pa</phoneme>',
      ruh: '<phoneme alphabet="ipa" ph="ɹɑː">rah</phoneme>',
      guh: '<phoneme alphabet="ipa" ph="ɡɑː">gah</phoneme>',
      '/sh/': '<phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme>',
      '/m/': '<phoneme alphabet="ipa" ph="mɑː">ma</phoneme>',
      '/ch/': '<phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme>',
      '/ee/': '<phoneme alphabet="ipa" ph="iː">eeh</phoneme>',
      '/a/': '<phoneme alphabet="ipa" ph="æ">ae</phoneme>',
    };
    for (const [cue, expected] of Object.entries(phonemeCueCases)) {
      assert.equal(formatSSMLBody(cue, true), expected);
    }
    const evil = formatSSMLBody('<sub alias="x"><audio src="evil"/></sub></speak><script>alert(1)</script>', false);
    assert.equal(evil.includes('<audio'), false);
    assert.equal(evil.includes('</speak>'), false);
    assert.equal(evil.includes('<script>'), false);
  });

  await t.test('TTS and Gemini reject untrusted CORS and invalid/missing auth tokens', async () => {
    const resCors = createMockRes();
    await ttsHandler({ method: 'POST', headers: { origin: 'https://evil.example' }, body: { text: 'cat' } }, resCors);
    assert.equal(resCors.statusCode, 403);

    const resNoAuth = createMockRes();
    await geminiHandler(
      { method: 'POST', headers: { origin: 'https://sound-voyage-app.vercel.app' }, body: { prompt: 'hello' } },
      resNoAuth
    );
    assert.equal(resNoAuth.statusCode, 401);

    const resBadAuth = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: 'Bearer a.b.c' },
        body: { text: 'cat' },
      },
      resBadAuth
    );
    assert.equal(resBadAuth.statusCode, 401);
  });

  await t.test('TTS and Gemini reject invalid Content-Type, unexpected fields, and invalid types', async () => {
    const resType = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: `Bearer ${VALID_JWT}`, 'content-type': 'text/plain' },
        body: { text: 'cat' },
      },
      resType
    );
    assert.equal(resType.statusCode, 415);

    const resExtra = createMockRes();
    await geminiHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: `Bearer ${VALID_JWT}`, 'content-type': 'application/json' },
        body: { prompt: 'hi', role: 'admin' },
      },
      resExtra
    );
    assert.equal(resExtra.statusCode, 400);

    const resBadFlag = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: `Bearer ${VALID_JWT}`, 'content-type': 'application/json' },
        body: { text: 'cat', isPhoneme: 'true' },
      },
      resBadFlag
    );
    assert.equal(resBadFlag.statusCode, 400);
  });

  await t.test('TTS retries once on 503, returns 504 on timeout, and enforces 429 per user', async () => {
    redisCount = 0;
    azureAttempts = 0;
    azureMode = '503-then-ok';
    const resRetry = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: `Bearer ${VALID_JWT}`, 'content-type': 'application/json' },
        body: { text: 'cat', isPhoneme: false, contentType: 'word' },
      },
      resRetry
    );
    assert.equal(resRetry.statusCode, 200);
    assert.equal(azureAttempts, 2);

    azureMode = 'timeout';
    const resTimeout = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: { origin: 'https://sound-voyage-app.vercel.app', authorization: `Bearer ${VALID_JWT}`, 'content-type': 'application/json' },
        body: { text: 'cat' },
      },
      resTimeout
    );
    assert.equal(resTimeout.statusCode, 504);

    redisCount = 120;
    const resRate = createMockRes();
    await ttsHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          authorization: `Bearer ${VALID_JWT}`,
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.77',
        },
        body: { text: 'cat' },
      },
      resRate
    );
    assert.equal(resRate.statusCode, 429);
    assert.ok(Number(resRate.headers['retry-after']) >= 1);
  });

  await t.test('Pre-auth rate limiting fails closed (503) in production on timeout/outage and falls back in dev', async () => {
    const origRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
    const origRedisTok = process.env.UPSTASH_REDIS_REST_TOKEN;
    const origStrict = process.env.ENFORCE_SHARED_RATE_LIMIT;

    // 1. Strict production outage/timeout -> 503 fail closed
    process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    const { default: telemetryProdHandler } = await import(`../api/telemetry.ts?strict=${Date.now()}`);
    const resProd503 = createMockRes();
    await telemetryProdHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          'content-type': 'application/json',
          'x-real-ip': '203.0.113.45',
        },
        body: { kind: 'runtime_error', message: 'test' },
      },
      resProd503
    );
    assert.equal(resProd503.statusCode, 503);

    // 2. Non-production development fallback -> accepts within per-IP threshold
    delete process.env.ENFORCE_SHARED_RATE_LIMIT;
    const { default: telemetryDevHandler } = await import(`../api/telemetry.ts?dev=${Date.now()}`);
    const resDev202 = createMockRes();
    await telemetryDevHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          'content-type': 'application/json',
          'x-real-ip': '203.0.113.46',
        },
        body: { kind: 'runtime_error', message: 'dev fallback test' },
      },
      resDev202
    );
    assert.equal(resDev202.statusCode, 202);

    if (origRedisUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = origRedisUrl;
    if (origRedisTok !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = origRedisTok;
    if (origStrict !== undefined) process.env.ENFORCE_SHARED_RATE_LIMIT = origStrict;
  });

  await t.test('TTS validates Azure audio responses, trims env config, and rejects empty/invalid upstream audio', async () => {
    const origFetch = globalThis.fetch;
    const origRegion = process.env.AZURE_SPEECH_REGION;
    const origKey = process.env.AZURE_SPEECH_KEY;
    const origDbUrl = process.env.VITE_DB_URL;
    const origDbKey = process.env.VITE_DB_ANON_KEY;
    const origStrict = process.env.ENFORCE_SHARED_RATE_LIMIT;

    delete process.env.ENFORCE_SHARED_RATE_LIMIT;
    process.env.AZURE_SPEECH_REGION = ' centralindia \n';
    process.env.AZURE_SPEECH_KEY = ' test-azure-key ';
    process.env.VITE_DB_URL = 'https://mock.supabase.co';
    process.env.VITE_DB_ANON_KEY = 'mock-anon';

    let azureStatus = 200;
    let azureBody = Uint8Array.from([0x49, 0x44, 0x33, 0x03]);
    let azureContentType = 'audio/mpeg';
    let dailyEnforceTest = false;
    let dailyRpcCalls = 0;

    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'user-tts-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/')) {
        if (dailyEnforceTest) {
          dailyRpcCalls += 1;
          const allowed = dailyRpcCalls <= 2; // 1st request: minute-window + daily; 2nd request: blocked
          return new Response(JSON.stringify({ allowed, count: dailyRpcCalls, retry_after_sec: 86400 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ allowed: true, count: 1, retry_after_sec: 60 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('.tts.speech.microsoft.com/')) {
        if (azureStatus !== 200) {
          return new Response('Unauthorized', { status: azureStatus });
        }
        return new Response(azureBody, {
          status: 200,
          headers: { 'Content-Type': azureContentType },
        });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    t.after(() => {
      globalThis.fetch = origFetch;
      if (origRegion !== undefined) process.env.AZURE_SPEECH_REGION = origRegion;
      else delete process.env.AZURE_SPEECH_REGION;
      if (origKey !== undefined) process.env.AZURE_SPEECH_KEY = origKey;
      else delete process.env.AZURE_SPEECH_KEY;
      if (origDbUrl !== undefined) process.env.VITE_DB_URL = origDbUrl;
      else delete process.env.VITE_DB_URL;
      if (origDbKey !== undefined) process.env.VITE_DB_ANON_KEY = origDbKey;
      else delete process.env.VITE_DB_ANON_KEY;
      if (origStrict !== undefined) process.env.ENFORCE_SHARED_RATE_LIMIT = origStrict;
    });

    const reqBase = {
      method: 'POST',
      headers: {
        origin: 'https://sound-voyage-app.vercel.app',
        authorization: 'Bearer a.b.c',
        'content-type': 'application/json',
        'x-real-ip': '203.0.113.88',
      },
      body: { text: 'doll', isPhoneme: false, contentType: 'word' },
    };

    // 1. Valid non-empty audio/mpeg succeeds with 200
    const resOk = createMockRes();
    await ttsHandler(reqBase, resOk);
    assert.equal(resOk.statusCode, 200);
    assert.ok(Buffer.isBuffer(resOk.body) && resOk.body.length > 0);

    // 2. Empty 0-byte 200 response from Azure is rejected as 502
    azureBody = new Uint8Array(0);
    const resEmpty = createMockRes();
    await ttsHandler(reqBase, resEmpty);
    assert.equal(resEmpty.statusCode, 502);

    // 3. Invalid upstream Content-Type is rejected as 502
    azureBody = Uint8Array.from([1, 2, 3]);
    azureContentType = 'text/plain';
    const resBadType = createMockRes();
    await ttsHandler(reqBase, resBadType);
    assert.equal(resBadType.statusCode, 502);

    // 4. Invalid Azure credentials (401 from Azure) returns 502
    azureStatus = 401;
    azureContentType = 'audio/mpeg';
    const resAuthErr = createMockRes();
    await ttsHandler(reqBase, resAuthErr);
    assert.equal(resAuthErr.statusCode, 502);

    // 5. Configurable daily rate limit enforcement returns 429 with Retry-After and daily headers
    const origDaily = process.env.TTS_DAILY_LIMIT_MAX_REQUESTS;
    process.env.TTS_DAILY_LIMIT_MAX_REQUESTS = '1';
    dailyEnforceTest = true;
    dailyRpcCalls = 0;
    const { default: ttsDailyHandler } = await import(`../api/tts.ts?daily=${Date.now()}`);
    azureStatus = 200;
    const resFirst = createMockRes();
    await ttsDailyHandler(reqBase, resFirst);
    assert.equal(resFirst.statusCode, 200);
    assert.equal(resFirst.headers['x-ratelimit-daily-limit'], '1');

    const resSecond = createMockRes();
    await ttsDailyHandler(reqBase, resSecond);
    assert.equal(resSecond.statusCode, 429);
    assert.ok(resSecond.headers['retry-after']);

    if (origDaily !== undefined) process.env.TTS_DAILY_LIMIT_MAX_REQUESTS = origDaily;
    else delete process.env.TTS_DAILY_LIMIT_MAX_REQUESTS;
  });
});

test('TTS pre-auth rate limiter reports safe provider diagnostics and keeps production fail-closed', async (t) => {
  const envNames = [
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VITE_DB_URL',
    'VITE_DB_ANON_KEY',
    'ENFORCE_SHARED_RATE_LIMIT',
    'VERCEL_ENV',
    'TTS_PREAUTH_IP_MAX_REQUESTS',
  ];
  const savedEnv = new Map(envNames.map((name) => [name, process.env[name]]));
  const restoreEnv = () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };

  await t.test('records Upstash HTTP failure and missing Supabase service role without exposing secrets', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    const logLines: string[] = [];

    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.failure.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'do-not-log-this-token';
    process.env.VITE_DB_URL = 'https://test-project.supabase.co';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';

    const { default: handler } = await import(`../api/tts.ts?preauth-failure=${Date.now()}`);
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('redis.failure.test/pipeline')) {
        return new Response('unavailable', { status: 503 });
      }
      throw new Error(`Unexpected fetch in pre-auth failure test: ${url}`);
    }) as typeof fetch;
    console.error = (message?: any) => logLines.push(String(message));

    t.after(() => {
      globalThis.fetch = originalFetch;
      console.error = originalConsoleError;
    });

    const response = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          'content-type': 'application/json',
          'x-request-id': 'preauth-failure-1',
          'x-real-ip': '203.0.113.56',
        },
        body: { text: 'child' },
      },
      response
    );

    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['retry-after'], '15');
    assert.equal(response.body.code, 'PREAUTH_RATE_LIMITER_UNAVAILABLE');
    assert.equal(response.body.requestId, 'preauth-failure-1');
    assert.equal(logLines.length, 1);
    const diagnostic = JSON.parse(logLines[0]);
    assert.equal(diagnostic.event, 'preauth_rate_limiter_unavailable');
    assert.deepEqual(diagnostic.rateLimitProviders, [
      { provider: 'upstash', outcome: 'failed', reason: 'http_error', httpStatus: 503 },
      {
        provider: 'supabase',
        outcome: 'not_configured',
        reason: 'missing_environment',
        missingEnv: ['SUPABASE_SERVICE_ROLE_KEY'],
      },
    ]);
    assert.equal(diagnostic.rateLimitDiagnosticsVersion, 2);
    assert.deepEqual(diagnostic.rateLimitConfiguration, {
      upstashConfigured: true,
      supabaseServiceRoleConfigured: false,
    });
    assert.equal(logLines[0].includes('do-not-log-this-token'), false);
  });

  await t.test('logs the sanitized Supabase RPC error details when both configured providers fail', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const logLines: string[] = [];

    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.failure.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'do-not-log-this-token';
    process.env.VITE_DB_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'do-not-log-this-service-role-key';
    process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';

    const { default: handler } = await import(`../api/tts.ts?preauth-rpc-error=${Date.now()}`);
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('redis.failure.test/pipeline')) {
        return new Response('unavailable', { status: 503 });
      }
      if (url.includes('/rest/v1/rpc/consume_preauth_rate_limit')) {
        return new Response(JSON.stringify({
          code: 'PGRST202',
          message: 'RPC failed service_role_key=do-not-log-this-service-role-key Bearer do-not-log-this-token',
        }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch in pre-auth RPC error test: ${url}`);
    }) as typeof fetch;
    console.error = (message?: any) => logLines.push(String(message));

    t.after(() => {
      globalThis.fetch = originalFetch;
      console.error = originalConsoleError;
      if (originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
    });

    const response = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          'content-type': 'application/json',
          'x-request-id': 'preauth-rpc-error-1',
          'x-real-ip': '203.0.113.58',
        },
        body: { text: 'child' },
      },
      response
    );

    assert.equal(response.statusCode, 503);
    const diagnostic = JSON.parse(logLines[0]);
    assert.equal(diagnostic.rateLimitDiagnosticsVersion, 2);
    assert.deepEqual(diagnostic.rateLimitProviders, [
      { provider: 'upstash', outcome: 'failed', reason: 'http_error', httpStatus: 503 },
      {
        provider: 'supabase',
        outcome: 'failed',
        reason: 'rpc_error',
        errorCode: 'PGRST202',
        errorMessage: 'RPC failed service_role_key=[REDACTED] Bearer [REDACTED]',
      },
    ]);
    assert.equal(logLines[0].includes('do-not-log-this'), false);
  });

  await t.test('uses the service-role RPC when Upstash is unconfigured and reaches Azure after auth and limits', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalEnvState = new Map(envNames.map((name) => [name, process.env[name]]));
    let preAuthRpcCalls = 0;
    let userRateLimitRpcCalls = 0;
    let azureCalls = 0;
    let azureSsml = '';

    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
    process.env.VITE_DB_URL = 'https://test-project.supabase.co';
    process.env.VITE_DB_ANON_KEY = 'test-anon-key';
    process.env.ENFORCE_SHARED_RATE_LIMIT = 'true';

    const { default: handler } = await import(`../api/tts.ts?preauth-fallback=${Date.now()}`);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/rest/v1/rpc/consume_preauth_rate_limit')) {
        preAuthRpcCalls += 1;
        return json({ allowed: true, count: 1, retry_after_sec: 60 });
      }
      if (url.includes('/rest/v1/rpc/consume_api_rate_limit')) {
        userRateLimitRpcCalls += 1;
        return json({ allowed: true, count: userRateLimitRpcCalls, retry_after_sec: 60 });
      }
      if (url.includes('/rest/v1/rpc/get_public_platform_config')) return json([]);
      if (url.includes('/rest/v1/rpc/record_api_telemetry_event')) return json({});
      if (url.includes('/auth/v1/user')) return json({ id: 'user-preauth-1' });
      if (url.includes('centralindia.tts.speech.microsoft.com')) {
        azureCalls += 1;
        azureSsml = String(init?.body || '');
        return new Response(Uint8Array.from([0x49, 0x44, 0x33, 0x03]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        });
      }
      throw new Error(`Unexpected fetch in pre-auth fallback test: ${url}`);
    }) as typeof fetch;

    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [name, value] of originalEnvState) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    const response = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sound-voyage-app.vercel.app',
          authorization: `Bearer ${VALID_JWT}`,
          'content-type': 'application/json',
          'x-request-id': 'preauth-fallback-1',
          'x-real-ip': '203.0.113.57',
        },
        body: { text: 'child', contentType: 'word' },
      },
      response
    );

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'audio/mpeg');
    assert.equal(response.headers['x-request-id'], 'preauth-fallback-1');
    assert.equal(preAuthRpcCalls, 1);
    assert.equal(userRateLimitRpcCalls, 2);
    assert.equal(azureCalls, 1);
    assert.match(azureSsml, /voice name="en-IN-NeerjaNeural"/);
  });

  await t.test('keeps concurrent requests atomically rate-limited and allows the request within quota', async (t) => {
    const originalFetch = globalThis.fetch;
    const originalEnvState = new Map(envNames.map((name) => [name, process.env[name]]));
    let redisCount = 0;
    let azureCalls = 0;

    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.concurrent.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-concurrent-token';
    process.env.TTS_PREAUTH_IP_MAX_REQUESTS = '1';
    process.env.VERCEL_ENV = 'production';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const { default: handler } = await import(`../api/tts.ts?preauth-concurrent=${Date.now()}`);
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('redis.concurrent.test/pipeline')) {
        redisCount += 1;
        return new Response(JSON.stringify([{ result: redisCount }, { result: 1 }, { result: 60 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'user-api-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('tts.speech.microsoft.com')) {
        azureCalls += 1;
        return new Response(Uint8Array.from([0x49, 0x44, 0x33]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        });
      }
      throw new Error(`Unexpected fetch in concurrent pre-auth test: ${url}`);
    }) as typeof fetch;

    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [name, value] of originalEnvState) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    const makeRequest = (requestId: string) => {
      const response = createMockRes();
      return handler(
        {
          method: 'POST',
          headers: {
            origin: 'https://sound-voyage-app.vercel.app',
            authorization: `Bearer ${VALID_JWT}`,
            'content-type': 'application/json',
            'x-request-id': requestId,
            'x-real-ip': '203.0.113.59',
          },
          body: { text: 'child', contentType: 'word' },
        },
        response
      ).then(() => response);
    };

    const responses = await Promise.all([makeRequest('preauth-concurrent-1'), makeRequest('preauth-concurrent-2')]);
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 429]);
    assert.equal(azureCalls, 1);
    assert.ok(responses.find((response) => response.statusCode === 429)?.headers['retry-after']);
  });

  t.after(restoreEnv);
});

test('getTrustedClientIp normalizes valid IPv4/IPv6, ignores spoofed X-Forwarded-For, and rejects invalid headers', async () => {
  const { getTrustedClientIp, normalizeIpCandidate } = await import('../api/_shared/clientIp.ts');
  const { parseJsonObjectBody } = await import('../api/_shared/http.ts');

  // 1. Spoofed X-Forwarded-For alone is never trusted
  assert.equal(
    getTrustedClientIp({
      headers: { 'x-forwarded-for': '198.51.100.99' },
      socket: { remoteAddress: '203.0.113.10' },
    }),
    '203.0.113.10'
  );

  // 2. Trusted Vercel header takes precedence over socket & XFF
  assert.equal(
    getTrustedClientIp({
      headers: {
        'x-forwarded-for': '1.2.3.4',
        'x-vercel-forwarded-for': '203.0.113.25',
      },
      socket: { remoteAddress: '10.0.0.1' },
    }),
    '203.0.113.25'
  );

  // 3. IPv4-mapped IPv6 unwraps cleanly to IPv4, IPv6 brackets/ports/zones normalize cleanly
  assert.equal(normalizeIpCandidate('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeIpCandidate('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(normalizeIpCandidate('203.0.113.8:54321'), '203.0.113.8');
  assert.equal(normalizeIpCandidate('fe80::1%eth0'), 'fe80::1');

  // 4. Malformed / forged multi-entry x-real-ip falls back safely
  assert.equal(
    getTrustedClientIp({
      headers: { 'x-real-ip': '198.51.100.1, 203.0.113.2' },
      socket: { remoteAddress: '198.51.100.44' },
    }),
    '198.51.100.44'
  );
  assert.equal(
    getTrustedClientIp({
      headers: { 'x-real-ip': 'not-an-ip\r\nX-Injected: 1' },
    }),
    'unknown'
  );

  // 5. Shared JSON parser handles string JSON and rejects malformed JSON, arrays, and wrong Content-Type
  assert.deepEqual(
    parseJsonObjectBody({ headers: { 'content-type': 'application/json' }, body: '{"prompt":"hello"}' }),
    { ok: true, data: { prompt: 'hello' } }
  );
  assert.equal(
    parseJsonObjectBody({ headers: { 'content-type': 'text/plain' }, body: '{}' }).status,
    415
  );
  assert.equal(
    parseJsonObjectBody({ headers: { 'content-type': 'application/json' }, body: '{bad json' }).status,
    400
  );
  assert.equal(
    parseJsonObjectBody({ headers: { 'content-type': 'application/json' }, body: ['a'] }).status,
    400
  );
});
