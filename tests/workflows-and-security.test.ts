import test from 'node:test';
import assert from 'node:assert/strict';

import { fetchTTSAudio, clearTTSAudioCache } from '@/lib/ttsClient';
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
    completed_levels: ['phoneme-pop-1'],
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
    gameId: 'phoneme-pop',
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
    gameId: 'phoneme-pop',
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
    gameId: 'phoneme-pop',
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
    gameId: 'phoneme-pop',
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
});
