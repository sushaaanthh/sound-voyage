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

export async function submitGameSession(params: GameSessionParams) {
  try {
    if (params.progressorId === 'demo') {
      return { success: true };
    }

    if (!isValidGameId(params.gameId)) {
      return { success: false, error: { message: 'Invalid game identifier' } };
    }

    const levelNum = Math.floor(Number(params.level));
    if (!Number.isFinite(levelNum) || levelNum < 1 || levelNum > 20) {
      return { success: false, error: { message: 'Invalid level number' } };
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return { success: false, error: { message: 'Authentication required' } };
    }

    const { data: profile, error: profileError } = await supabase
      .from('progressors')
      .select('auth_user_id, completed_levels, assigned_levels')
      .eq('id', params.progressorId)
      .maybeSingle();

    if (profileError || !profile) {
      return { success: false, error: { message: 'Progressor not found' } };
    }

    if (profile.auth_user_id !== user.id) {
      return { success: false, error: { message: 'Unauthorized: not your progressor' } };
    }

    const currentCompleted = Array.isArray(profile.completed_levels)
      ? profile.completed_levels.map(String)
      : [];
    const currentAssigned = Array.isArray(profile.assigned_levels)
      ? profile.assigned_levels.map(String)
      : [];

    if (levelNum >= 3 && !isLevelUnlockedForProgressor(params.gameId, levelNum, currentCompleted, currentAssigned)) {
      return { success: false, error: { message: 'Unauthorized: level not assigned' } };
    }

    const clampedAccuracy = Math.max(0, Math.min(100, Number(params.accuracy) || 0));
    const clampedScore = Math.max(0, Number(params.score) || 0);
    const clampedTotalQuestions = Math.max(1, Math.floor(Number(params.totalQuestions) || 1));
    const sanitizedTimeTaken = String(params.timeTaken ?? '00:00').slice(0, 32);

    let { error: insertError } = await supabase.from('game_sessions').insert([
      {
        progressor_id: params.progressorId,
        game_id: params.gameId,
        level: levelNum,
        score: clampedScore,
        total_questions: clampedTotalQuestions,
        accuracy: clampedAccuracy,
        time_taken: sanitizedTimeTaken
      }
    ]);

    // Backward compatibility: if DB RLS still only allows legacy 'position-pilot', persist under the legacy ID cleanly
    if (insertError?.code === '42501' && params.gameId === 'sound-pilot') {
      const retry = await supabase.from('game_sessions').insert([
        {
          progressor_id: params.progressorId,
          game_id: 'position-pilot',
          level: levelNum,
          score: clampedScore,
          total_questions: clampedTotalQuestions,
          accuracy: clampedAccuracy,
          time_taken: sanitizedTimeTaken
        }
      ]);
      insertError = retry.error;
    }

    if (insertError) {
      console.error('Failed to save game session telemetry:', insertError.message);
      reportRuntimeError('telemetryUtils.insertGameSession', insertError, 'db_error');
      return { success: false, error: insertError };
    }

    if (clampedAccuracy >= 60) {
      void triggerPushNotification('progress_update', { progressorId: params.progressorId });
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
          .eq('id', params.progressorId);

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
