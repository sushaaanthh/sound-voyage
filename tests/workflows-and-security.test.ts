import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTTSCacheKey,
  clearTTSAudioCache,
  clearTTSLatencyMetrics,
  fetchTTSAudio,
  getTTSLatencyMetrics,
  playTTSAudio,
  preloadTTSAudio,
  preloadTTSItems,
  stopCurrentTTSPlayback,
} from '@/lib/ttsClient';
import { submitGameSession } from '@/utils/telemetryUtils';
import { supabase } from '@/lib/supabase';

test('ttsClient deduplicates concurrent requests, caches blobs, and respects 4xx non-fallback', async (t) => {
  clearTTSAudioCache();
  const originalFetch = globalThis.fetch;
  const originalGetSession = supabase.auth.getSession;
  const originalCreateObjectURL = URL.createObjectURL;

  let ttsFetchCount = 0;
  let mockStatus = 200;

  supabase.auth.getSession = (async () => ({
    data: { session: { access_token: 'mock-jwt' } as any },
    error: null,
  })) as any;

  let urlCounter = 0;
  URL.createObjectURL = () => `blob:test/${++urlCounter}`;

  globalThis.fetch = (async () => {
    ttsFetchCount += 1;
    await new Promise((r) => setTimeout(r, 15));
    if (mockStatus !== 200) {
      return new Response('err', { status: mockStatus });
    }
    return new Response(new Blob([Uint8Array.from([1, 2, 3])], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    supabase.auth.getSession = originalGetSession;
    URL.createObjectURL = originalCreateObjectURL;
    clearTTSAudioCache();
  });

  // Concurrent requests for same word share 1 network call
  const [u1, u2] = await Promise.all([
    fetchTTSAudio('apple', false, 'word'),
    fetchTTSAudio('apple', false, 'word'),
  ]);
  assert.ok(u1 && u2);
  assert.equal(ttsFetchCount, 1);

  // Subsequent call hits cache with 0 network calls
  const u3 = await fetchTTSAudio('apple', false, 'word');
  assert.ok(u3);
  assert.equal(ttsFetchCount, 1);

  // Clear cache and verify 429 returns null cleanly
  clearTTSAudioCache();
  mockStatus = 429;
  const u4 = await fetchTTSAudio('banana', false, 'word');
  assert.equal(u4, null);
  assert.equal(ttsFetchCount, 2);

  clearTTSAudioCache();
  let preAuthFailureRequests = 0;
  globalThis.fetch = (async () => {
    preAuthFailureRequests += 1;
    return new Response(JSON.stringify({
      error: 'TTS rate limiting is temporarily unavailable. Please retry shortly.',
      code: 'PREAUTH_RATE_LIMITER_UNAVAILABLE',
      requestId: 'preauth-test-1',
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'preauth-test-1' },
    });
  }) as typeof fetch;
  const unavailable = await fetchTTSAudio('child', false, 'word');
  assert.equal(unavailable, null);
  assert.equal(preAuthFailureRequests, 1);

  // Empty 0-byte audio/mpeg blob is rejected and not cached
  clearTTSAudioCache();
  globalThis.fetch = (async () => {
    return new Response(new Blob([], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;
  const uEmpty = await fetchTTSAudio('empty', false, 'word');
  assert.equal(uEmpty, null);
});

test('playTTSAudio awaits completion, handles repeated playback, and falls back to speechSynthesis on failure', async (t) => {
  clearTTSAudioCache();
  const origWindow = (globalThis as any).window;
  const origAudio = (globalThis as any).Audio;
  const origUtterance = (globalThis as any).SpeechSynthesisUtterance;
  const origFetch = globalThis.fetch;
  const origGetSession = supabase.auth.getSession;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const spokenFallbackTexts: string[] = [];
  let audioPlayCalls = 0;
  let shouldRejectPlay = false;

  supabase.auth.getSession = (async () => ({
    data: { session: { access_token: 'mock-jwt' } as any },
    error: null,
  })) as any;

  URL.createObjectURL = () => 'blob:mock-audio';
  URL.revokeObjectURL = () => {};

  (globalThis as any).SpeechSynthesisUtterance = class MockUtterance {
    text: string;
    lang = '';
    rate = 1;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  };

  (globalThis as any).window = {
    speechSynthesis: {
      cancel: () => {},
      speak: (u: any) => {
        spokenFallbackTexts.push(u.text);
        setTimeout(() => u.onend?.(), 5);
      },
    },
  };

  (globalThis as any).Audio = class MockAudio {
    volume = 1;
    preload = 'auto';
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    play() {
      audioPlayCalls += 1;
      if (shouldRejectPlay) {
        return Promise.reject(new Error('NotAllowedError'));
      }
      setTimeout(() => this.onended?.(), 5);
      return Promise.resolve();
    }
  };

  globalThis.fetch = (async () =>
    new Response(new Blob([Uint8Array.from([1, 2, 3, 4])], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    })) as typeof fetch;

  t.after(() => {
    (globalThis as any).window = origWindow;
    (globalThis as any).Audio = origAudio;
    (globalThis as any).SpeechSynthesisUtterance = origUtterance;
    globalThis.fetch = origFetch;
    supabase.auth.getSession = origGetSession;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    clearTTSAudioCache();
  });

  // 1. Successful playback & repeated playback
  await playTTSAudio('doll', false, 'word');
  await playTTSAudio('doll', false, 'word');
  assert.equal(audioPlayCalls, 2);
  assert.equal(spokenFallbackTexts.length, 0);

  // 2. Playback rejection never falls back to speechSynthesis and rejects clearly
  shouldRejectPlay = true;
  await assert.rejects(
    () => playTTSAudio('Where do you hear the <phoneme alphabet="ipa" ph="ʃ">shh</phoneme> sound?', false, 'question'),
    /NotAllowedError/
  );
  assert.equal(spokenFallbackTexts.length, 0);

  // 3. Transient 503 retries once and succeeds; network failure rejects without speechSynthesis
  shouldRejectPlay = false;
  clearTTSAudioCache();
  let attempt = 0;
  globalThis.fetch = (async () => {
    attempt += 1;
    if (attempt === 1) {
      return new Response('Service Unavailable', { status: 503 });
    }
    return new Response(new Blob([Uint8Array.from([1, 2, 3, 4])], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;
  await playTTSAudio('dog', false, 'word');
  assert.equal(attempt, 2);

  // 4. preloadTTSAudio populates cache so subsequent playTTSAudio makes 0 network calls
  let preloadCalls = 0;
  globalThis.fetch = (async () => {
    preloadCalls += 1;
    return new Response(new Blob([Uint8Array.from([1, 2, 3, 4])], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;
  await preloadTTSAudio(['sun', 'sun'], false, 'word');
  assert.equal(preloadCalls, 1);
  await playTTSAudio('sun', false, 'word');
  assert.equal(preloadCalls, 1);

  // 5. Network failure rejects cleanly without invoking speechSynthesis
  clearTTSAudioCache();
  globalThis.fetch = (async () => {
    throw new Error('NetworkError');
  }) as typeof fetch;
  await assert.rejects(
    () => playTTSAudio('cat', false, 'word'),
    /Azure TTS audio generation failed/
  );
  assert.equal(spokenFallbackTexts.length, 0);
});

test('ttsClient preloads via AudioBuffer, instruments latency (<500ms on cache hit), and invalidates keys on SSML changes', async (t) => {
  clearTTSAudioCache();
  clearTTSLatencyMetrics();
  const origWindow = (globalThis as any).window;
  const origFetch = globalThis.fetch;
  const origGetSession = supabase.auth.getSession;

  let networkCalls = 0;
  let activeStops = 0;

  supabase.auth.getSession = (async () => ({
    data: { session: { access_token: 'mock-jwt' } as any },
    error: null,
  })) as any;

  class MockAudioContext {
    state = 'running';
    destination = {};
    async resume() {
      this.state = 'running';
    }
    async decodeAudioData(_buf: ArrayBuffer) {
      return { duration: 0.4 } as unknown as AudioBuffer;
    }
    createBufferSource() {
      const node: any = {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {
          setTimeout(() => node.onended?.(), 5);
        },
        stop() {
          activeStops += 1;
          node.onended?.();
        },
      };
      return node;
    }
  }

  (globalThis as any).window = {
    AudioContext: MockAudioContext,
  };

  globalThis.fetch = (async () => {
    networkCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(new Blob([Uint8Array.from([1, 2, 3, 4])], { type: 'audio/mpeg' }), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;

  t.after(() => {
    stopCurrentTTSPlayback();
    (globalThis as any).window = origWindow;
    globalThis.fetch = origFetch;
    supabase.auth.getSession = origGetSession;
    clearTTSAudioCache();
    clearTTSLatencyMetrics();
  });

  // Pronunciation SSML changes always generate distinct cache keys
  const oldKey = buildTTSCacheKey('Where do you hear the <phoneme alphabet="ipa" ph="ʃ">sha</phoneme> sound?', false, 'question');
  const newKey = buildTTSCacheKey('Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme><break time="120ms"/> sound?', false, 'question');
  assert.notEqual(oldKey, newKey);

  // Preload question + word concurrently
  const ssml = 'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme><break time="120ms"/> sound?';
  await preloadTTSItems(
    [
      { text: ssml, isPhoneme: false, contentType: 'question' },
      { text: 'shy', isPhoneme: false, contentType: 'word' },
      { text: 'shy', isPhoneme: false, contentType: 'word' },
    ],
    { concurrency: 4, decode: true }
  );
  assert.equal(networkCalls, 2);

  // Preloaded buffer playback makes 0 network calls and starts in well under 500ms
  await playTTSAudio(ssml, false, 'question');
  await playTTSAudio('shy', false, 'word');
  assert.equal(networkCalls, 2);

  const metrics = getTTSLatencyMetrics();
  assert.equal(metrics.length, 2);
  assert.equal(metrics[0].cacheStatus, 'buffer-hit');
  assert.equal(metrics[0].ttsGenerationMs, 0);
  assert.ok(metrics[0].clickToPlaybackMs < 500);
  assert.equal(metrics[1].cacheStatus, 'buffer-hit');
  assert.ok(metrics[1].clickToPlaybackMs < 500);

  // Rapid repeated clicks stop prior playback cleanly without overlapping
  await Promise.all([
    playTTSAudio(ssml, false, 'question'),
    playTTSAudio('shy', false, 'word'),
  ]);
  assert.ok(activeStops >= 1);

  // Aborted preload skips remaining work
  const controller = new AbortController();
  controller.abort();
  await preloadTTSItems([{ text: 'unfetched-word', contentType: 'word' }], { signal: controller.signal });
  assert.equal(networkCalls, 2);
});

test('submitGameSession enforces ownership, level gates, bounds, and sound-sync/synk dual-key progression', async (t) => {
  const originalGetUser = supabase.auth.getUser;
  const originalFrom = supabase.from;

  let currentUid: string | null = 'student-auth-1';
  const insertedSessions: any[] = [];
  const updatedProgressors: any[] = [];
  const dbProgressor = {
    id: 'PRG-TEST01',
    auth_user_id: 'student-auth-1',
    completed_levels: ['sound-pop-1'],
    assigned_levels: ['sound-synk-3'],
  };

  supabase.auth.getUser = (async () => ({
    data: { user: currentUid ? ({ id: currentUid } as any) : null },
    error: currentUid ? null : new Error('No user'),
  })) as any;

  supabase.from = ((table: string) => {
    if (table === 'progressors') {
      return {
        select: () => ({
          eq: (_col: string, val: string) => ({
            maybeSingle: async () => ({
              data: val === dbProgressor.id ? dbProgressor : null,
              error: null,
            }),
          }),
        }),
        update: (payload: any) => ({
          eq: async (_col: string, val: string) => {
            updatedProgressors.push({ id: val, payload });
            return { error: null };
          },
        }),
      } as any;
    }
    if (table === 'game_sessions') {
      return {
        insert: async (rows: any[]) => {
          insertedSessions.push(...rows);
          return { error: null };
        },
      } as any;
    }
    throw new Error(`Unexpected table ${table}`);
  }) as any;

  t.after(() => {
    supabase.auth.getUser = originalGetUser;
    supabase.from = originalFrom;
  });

  // 1. Demo mode skips DB writes
  const demoRes = await submitGameSession({
    progressorId: 'demo',
    gameId: 'sound-pop',
    level: 1,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:45',
  });
  assert.equal(demoRes.success, true);
  assert.equal(insertedSessions.length, 0);

  // 2. Unauthenticated rejected
  currentUid = null;
  const unauthRes = await submitGameSession({
    progressorId: 'PRG-TEST01',
    gameId: 'sound-pop',
    level: 1,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:45',
  });
  assert.equal(unauthRes.success, false);

  // 3. Cross-account IDOR rejected
  currentUid = 'attacker-auth-999';
  const idorRes = await submitGameSession({
    progressorId: 'PRG-TEST01',
    gameId: 'sound-pop',
    level: 1,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:45',
  });
  assert.equal(idorRes.success, false);

  // 4. Unassigned level >= 3 rejected for owning student
  currentUid = 'student-auth-1';
  const unassignedRes = await submitGameSession({
    progressorId: 'PRG-TEST01',
    gameId: 'sound-pop',
    level: 5,
    score: 10,
    totalQuestions: 10,
    accuracy: 100,
    timeTaken: '00:30',
  });
  assert.equal(unassignedRes.success, false);

  // 5. Assigned sound-sync level 3 saves clamped telemetry & writes dual completed_levels keys
  const validRes = await submitGameSession({
    progressorId: 'PRG-TEST01',
    gameId: 'sound-sync',
    level: 3,
    score: 10,
    totalQuestions: 10,
    accuracy: 140, // clamped to 100
    timeTaken: '01:05',
  });
  assert.equal(validRes.success, true);
  assert.equal(insertedSessions.length, 1);
  assert.equal(insertedSessions[0].accuracy, 100);
  assert.equal(updatedProgressors.length, 1);
  assert.ok(updatedProgressors[0].payload.completed_levels.includes('sound-sync-3'));
  assert.ok(updatedProgressors[0].payload.completed_levels.includes('sound-synk-3'));

  // 6. Sound Pilot accepts legacy position-pilot-3 assignment and falls back cleanly on RLS 42501
  dbProgressor.assigned_levels.push('position-pilot-3');
  let sessionInsertAttempt = 0;
  const origFrom = supabase.from;
  supabase.from = ((table: string) => {
    if (table === 'game_sessions') {
      return {
        insert: async (rows: any[]) => {
          sessionInsertAttempt += 1;
          if (sessionInsertAttempt === 1 && rows[0]?.game_id === 'sound-pilot') {
            return { error: { code: '42501', message: 'row-level security policy violation' } };
          }
          insertedSessions.push(...rows);
          return { error: null };
        },
      } as any;
    }
    return origFrom(table);
  }) as any;

  const pilotRes = await submitGameSession({
    progressorId: 'PRG-TEST01',
    gameId: 'sound-pilot',
    level: 3,
    score: 9,
    totalQuestions: 10,
    accuracy: 90,
    timeTaken: '00:55',
  });
  assert.equal(pilotRes.success, true);
  assert.equal(insertedSessions[1].game_id, 'position-pilot');
  assert.ok(updatedProgressors[1].payload.completed_levels.includes('position-pilot-3'));
});

test('Sound Pilot backward compatibility and telemetry validation enforce strict rules', async (t) => {
  const originalGetUser = supabase.auth.getUser;
  const originalFrom = supabase.from;

  const progressorState = {
    id: 'PRG-PILOT1',
    auth_user_id: 'pilot-user-1',
    completed_levels: ['sound-pilot-1', 'position-pilot-1'],
    assigned_levels: ['sound-pilot-3', 'position-pilot-4', 'sound-trail-3'],
  };

  let insertedRows: any[] = [];
  let updatedLevelsPayloads: string[][] = [];
  let insertHandler: (rows: any[]) => Promise<{ error: any }> = async (rows) => {
    insertedRows.push(...rows);
    return { error: null };
  };

  supabase.auth.getUser = (async () => ({
    data: { user: { id: 'pilot-user-1' } as any },
    error: null,
  })) as any;

  supabase.from = ((table: string) => {
    if (table === 'progressors') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                auth_user_id: progressorState.auth_user_id,
                completed_levels: [...progressorState.completed_levels],
                assigned_levels: [...progressorState.assigned_levels],
              },
              error: null,
            }),
          }),
        }),
        update: (payload: any) => ({
          eq: async () => {
            updatedLevelsPayloads.push(payload.completed_levels);
            progressorState.completed_levels = [...payload.completed_levels];
            return { error: null };
          },
        }),
      } as any;
    }
    if (table === 'game_sessions') {
      return {
        insert: async (rows: any[]) => insertHandler(rows),
      } as any;
    }
    throw new Error(`Unexpected table ${table}`);
  }) as any;

  t.after(() => {
    supabase.auth.getUser = originalGetUser;
    supabase.from = originalFrom;
  });

  // 1. Canonical sound-pilot succeeds directly without fallback when DB RLS accepts it
  const directRes = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pilot',
    level: 3,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:40',
  });
  assert.equal(directRes.success, true);
  assert.equal(insertedRows.length, 1);
  assert.equal(insertedRows[0].game_id, 'sound-pilot');
  assert.ok(progressorState.completed_levels.includes('sound-pilot-3'));

  // 2. Non-42501 DB error must NOT trigger legacy position-pilot fallback
  insertedRows = [];
  let attemptCount = 0;
  insertHandler = async () => {
    attemptCount += 1;
    return { error: { code: '23505', message: 'duplicate key error' } };
  };
  const nonRlsRes = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pilot',
    level: 3,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:40',
  });
  assert.equal(nonRlsRes.success, false);
  assert.equal(attemptCount, 1);

  // 3. When both canonical and legacy inserts fail with 42501, error is returned cleanly
  attemptCount = 0;
  insertHandler = async () => {
    attemptCount += 1;
    return { error: { code: '42501', message: 'row-level security policy violation' } };
  };
  const bothFailRes = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pilot',
    level: 4,
    score: 9,
    totalQuestions: 10,
    accuracy: 90,
    timeTaken: '00:50',
  });
  assert.equal(bothFailRes.success, false);
  assert.equal(attemptCount, 2);

  // 4. Legacy position-pilot-4 assignment does not duplicate already-completed keys
  updatedLevelsPayloads = [];
  insertedRows = [];
  insertHandler = async (rows) => {
    if (rows[0]?.game_id === 'sound-pilot') {
      return { error: { code: '42501', message: 'new row violates row-level security policy' } };
    }
    insertedRows.push(...rows);
    return { error: null };
  };
  const legacyRes = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pilot',
    level: 4,
    score: 9,
    totalQuestions: 10,
    accuracy: 90,
    timeTaken: '00:42',
  });
  assert.equal(legacyRes.success, true);
  assert.equal(insertedRows[0].game_id, 'position-pilot');
  assert.equal(new Set(progressorState.completed_levels).size, progressorState.completed_levels.length);

  // 5. Malformed / out-of-bounds score, NaN, unexpected fields, or negative timeTaken fail cleanly
  const badScore = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pop',
    level: 1,
    score: 15,
    totalQuestions: 10,
    accuracy: 100,
    timeTaken: '00:20',
  });
  assert.equal(badScore.success, false);

  const nanScore = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pop',
    level: 1,
    score: Number.NaN,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: '00:20',
  });
  assert.equal(nanScore.success, false);

  const badTime = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-pop',
    level: 1,
    score: 8,
    totalQuestions: 10,
    accuracy: 80,
    timeTaken: -5,
  });
  assert.equal(badTime.success, false);

  // 6. Sound Trail preserves valid decimal score up to 10 (even if totalQuestions < 10)
  insertedRows = [];
  insertHandler = async (rows) => {
    insertedRows.push(...rows);
    return { error: null };
  };
  const trailRes = await submitGameSession({
    progressorId: 'PRG-PILOT1',
    gameId: 'sound-trail',
    level: 3,
    score: 9.75,
    totalQuestions: 5,
    accuracy: 97.5,
    timeTaken: '00:58',
  });
  assert.equal(trailRes.success, true);
  assert.equal(insertedRows[0].score, 9.75);
});
