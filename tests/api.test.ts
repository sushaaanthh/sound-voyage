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
