import { supabase } from '@/lib/supabase';
import { isValidGameId, isLevelUnlockedForProgressor } from '@/lib/security';
import { reportRuntimeError } from '@/lib/monitoring';
import { triggerPushNotification } from '@/lib/pushNotifications';

export interface GameSessionParams {
  progressorId: string;
  gameId: string;
  level: number;
  score: number;
  totalQuestions: number;
  accuracy: number;
  timeTaken: string | number;
}

const ALLOWED_PARAM_KEYS = new Set([
  'progressorId',
  'gameId',
  'level',
  'score',
  'totalQuestions',
  'accuracy',
  'timeTaken',
]);

const PROGRESSOR_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

function isLegacyPilotRlsError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error || error.code !== '42501') return false;
  if (!error.message) return true;
  return /row-level security|policy|permission/i.test(error.message);
}

export async function submitGameSession(params: GameSessionParams) {
  try {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return { success: false, error: { message: 'Invalid session payload' } };
    }

    for (const key of Object.keys(params)) {
      if (!ALLOWED_PARAM_KEYS.has(key)) {
        return { success: false, error: { message: 'Unexpected field in session payload' } };
      }
    }

    if (params.progressorId === 'demo') {
      return { success: true };
    }

    if (typeof params.progressorId !== 'string' || !PROGRESSOR_ID_PATTERN.test(params.progressorId.trim())) {
      return { success: false, error: { message: 'Invalid progressor identifier' } };
    }
    const cleanProgressorId = params.progressorId.trim();

    if (!isValidGameId(params.gameId)) {
      return { success: false, error: { message: 'Invalid game identifier' } };
    }

    const rawLevel = Number(params.level);
    const levelNum = Math.floor(rawLevel);
    if (!Number.isFinite(rawLevel) || levelNum < 1 || levelNum > 20) {
      return { success: false, error: { message: 'Invalid level number' } };
    }

    const rawTotalQuestions = Number(params.totalQuestions);
    const clampedTotalQuestions = Math.floor(rawTotalQuestions);
    if (!Number.isFinite(rawTotalQuestions) || clampedTotalQuestions < 1 || clampedTotalQuestions > 500) {
      return { success: false, error: { message: 'Invalid total questions count' } };
    }

    const rawScore = Number(params.score);
    const maxAllowedScore = params.gameId === 'sound-trail' ? Math.max(10, clampedTotalQuestions) : clampedTotalQuestions;
    if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > maxAllowedScore) {
      return { success: false, error: { message: 'Invalid session score' } };
    }
    const sanitizedScore = params.gameId === 'sound-trail' ? Number(rawScore.toFixed(2)) : Math.floor(rawScore);

    const rawAccuracy = Number(params.accuracy);
    if (!Number.isFinite(rawAccuracy)) {
      return { success: false, error: { message: 'Invalid accuracy value' } };
    }
    const clampedAccuracy = Math.max(0, Math.min(100, rawAccuracy));

    if (typeof params.timeTaken === 'number') {
      if (!Number.isFinite(params.timeTaken) || params.timeTaken < 0 || params.timeTaken > 86400) {
        return { success: false, error: { message: 'Invalid time taken' } };
      }
    } else if (typeof params.timeTaken !== 'string' || params.timeTaken.trim().length === 0) {
      return { success: false, error: { message: 'Invalid time taken' } };
    }
    const sanitizedTimeTaken = String(params.timeTaken)
      .replace(/[\x00-\x1F\x7F]/g, '')
      .trim()
      .slice(0, 32);

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return { success: false, error: { message: 'Authentication required' } };
    }

    const { data: profile, error: profileError } = await supabase
      .from('progressors')
      .select('auth_user_id, completed_levels, assigned_levels')
      .eq('id', cleanProgressorId)
      .maybeSingle();

    if (profileError || !profile) {
      return { success: false, error: { message: 'Progressor not found' } };
    }

    if (profile.auth_user_id !== user.id) {
      return { success: false, error: { message: 'Unauthorized: not your progressor' } };
    }

    const currentCompleted = Array.from(
      new Set(Array.isArray(profile.completed_levels) ? profile.completed_levels.map(String) : [])
    );
    const currentAssigned = Array.isArray(profile.assigned_levels)
      ? profile.assigned_levels.map(String)
      : [];

    if (levelNum >= 3 && !isLevelUnlockedForProgressor(params.gameId, levelNum, currentCompleted, currentAssigned)) {
      return { success: false, error: { message: 'Unauthorized: level not assigned' } };
    }

    const sessionPayload = {
      progressor_id: cleanProgressorId,
      game_id: params.gameId,
      level: levelNum,
      score: sanitizedScore,
      total_questions: clampedTotalQuestions,
      accuracy: clampedAccuracy,
      time_taken: sanitizedTimeTaken,
    };

    let { error: insertError } = await supabase.from('game_sessions').insert([sessionPayload]);

    // Backward compatibility: fall back to 'position-pilot' ONLY on RLS 42501 policy rejection
    if (params.gameId === 'sound-pilot' && isLegacyPilotRlsError(insertError)) {
      const retry = await supabase.from('game_sessions').insert([
        {
          ...sessionPayload,
          game_id: 'position-pilot',
        },
      ]);
      insertError = retry.error;
    }

    if (insertError) {
      console.error('Failed to save game session telemetry:', insertError.message);
      reportRuntimeError('telemetryUtils.insertGameSession', insertError, 'db_error');
      return { success: false, error: insertError };
    }

    if (clampedAccuracy >= 60) {
      void triggerPushNotification('progress_update', { progressorId: cleanProgressorId });
    }

    if (clampedAccuracy > 70) {
      let primaryKey = `${params.gameId}-${levelNum}`;

      let alternateKey = '';
      if (params.gameId === 'sound-sync') {
        alternateKey = `sound-synk-${levelNum}`;
      } else if (params.gameId === 'sound-synk') {
        alternateKey = `sound-sync-${levelNum}`;
      } else if (params.gameId === 'sound-pilot') {
        const legacyKey = `position-pilot-${levelNum}`;
        if (levelNum >= 3 && !currentAssigned.includes(primaryKey) && currentAssigned.includes(legacyKey)) {
          primaryKey = legacyKey;
        } else if (levelNum < 3) {
          alternateKey = legacyKey;
        }
      } else if (params.gameId === 'position-pilot') {
        const canonicalKey = `sound-pilot-${levelNum}`;
        if (levelNum < 3 || currentAssigned.includes(canonicalKey)) {
          alternateKey = canonicalKey;
        }
      }

      const nextCompleted = [...currentCompleted];
      let updated = false;

      if (!nextCompleted.includes(primaryKey)) {
        nextCompleted.push(primaryKey);
        updated = true;
      }

      if (alternateKey && !nextCompleted.includes(alternateKey)) {
        nextCompleted.push(alternateKey);
        updated = true;
      }

      if (updated) {
        const { error: updateError } = await supabase
          .from('progressors')
          .update({ completed_levels: nextCompleted })
          .eq('id', cleanProgressorId);

        if (updateError) {
          console.error('Failed to update completed_levels in database:', updateError.message);
          return { success: true, warning: 'Telemetry inserted, but completed_levels update failed.' };
        }
      }
    }

    return { success: true };
  } catch (err) {
    console.error('Unexpected error during game session submission:', err);
    return { success: false, error: err };
  }
}
