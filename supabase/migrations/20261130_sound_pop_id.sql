-- Additive migration: support 'sound-pop' as the primary game_id while keeping 'phoneme-pop' for backwards compatibility.

DROP POLICY IF EXISTS "Owning progressor can insert own game sessions" ON public.game_sessions;
CREATE POLICY "Owning progressor can insert own game sessions"
  ON public.game_sessions FOR INSERT
  WITH CHECK (
    public.owns_progressor_as_student(progressor_id)
    AND game_id IN ('sound-pop', 'phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sync', 'sound-sorter')
    AND level >= 1
    AND level <= 20
    AND accuracy >= 0
    AND accuracy <= 100
    AND score >= 0
    AND total_questions >= 1
  );

UPDATE public.admin_settings
SET enabled_games = array_replace(enabled_games, 'phoneme-pop', 'sound-pop')
WHERE 'phoneme-pop' = ANY(enabled_games)
  AND NOT ('sound-pop' = ANY(enabled_games));
