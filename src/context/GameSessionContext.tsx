import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import {
  clearVoyageSessionStorage,
  getCanonicalRouteGameId,
  getGameIdAliases,
  getMaxLevelForGame,
  hasBadgeKey,
  hasCompletedAllLevelsForGame,
  isValidGameId,
  isLevelUnlockedForProgressor,
} from '@/lib/security';
import { clearTTSAudioCache } from '@/lib/ttsClient';
import { triggerPushNotification } from '@/lib/pushNotifications';

interface GameSessionContextType {
  progressorId: string | null;
  name: string | null;
  completedLevels: string[];
  assignedLevels: string[];
  earnedBadges: string[];
  setProgressor: (progressorId: string) => Promise<void>;
  saveGameResult: (
    gameId: string,
    level: number,
    score: number,
    accuracy: number,
    timeTaken: string,
    totalQuestions: number
  ) => Promise<string[]>;
  awardBadgeToUser: (gameId: string, completedLevelsOverride?: string[]) => Promise<boolean>;
  updateSession: (id: string, name: string, completedLevels: string[], assignedLevels: string[], earnedBadges: string[]) => void;
  resetSession: () => void;
}

const GameSessionContext = createContext<GameSessionContextType | undefined>(undefined);

async function verifyProgressorOwnership(progressorId: string): Promise<boolean> {
  try {
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return false;

    const { data: profile } = await supabase
      .from('progressors')
      .select('auth_user_id')
      .eq('id', progressorId)
      .maybeSingle();

    if (!profile) return false;
    return profile.auth_user_id === user.id;
  } catch {
    return false;
  }
}

export const GameSessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [progressorId, setProgressorId] = useState<string | null>(() => {
    return sessionStorage.getItem('voyage_progressor_id');
  });
  const [name, setName] = useState<string | null>(() => {
    return sessionStorage.getItem('voyage_progressor_name');
  });
  const [completedLevels, setCompletedLevels] = useState<string[]>(() => {
    const saved = sessionStorage.getItem('voyage_completed_levels');
    try {
      const parsed = saved ? JSON.parse(saved) : [];
      return (Array.isArray(parsed) ? parsed : []).map(l => String(l));
    } catch {
      return [];
    }
  });

  const [assignedLevels, setAssignedLevels] = useState<string[]>(() => {
    const saved = sessionStorage.getItem('voyage_assigned_levels');
    try {
      const parsed = saved ? JSON.parse(saved) : [];
      return (Array.isArray(parsed) ? parsed : []).map(l => String(l));
    } catch {
      return [];
    }
  });

  const [earnedBadges, setEarnedBadges] = useState<string[]>(() => {
    const saved = sessionStorage.getItem('voyage_earned_badges');
    try {
      const parsed = saved ? JSON.parse(saved) : [];
      return (Array.isArray(parsed) ? parsed : []).map(b => String(b));
    } catch {
      return [];
    }
  });

  const resetSession = useCallback(() => {
    setProgressorId(null);
    setName(null);
    setCompletedLevels([]);
    setAssignedLevels([]);
    setEarnedBadges([]);
    clearVoyageSessionStorage();
    clearTTSAudioCache();
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session) {
        resetSession();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [resetSession]);

  const updateSession = useCallback((id: string, newName: string, levels: any[], assigned: any[], badges: any[]) => {
    setProgressorId(id);
    setName(newName);

    const stringLevels = (Array.isArray(levels) ? levels : []).map(l => String(l));
    setCompletedLevels(stringLevels);

    const stringAssigned = (Array.isArray(assigned) ? assigned : []).map(l => String(l));
    setAssignedLevels(stringAssigned);

    const stringBadges = (Array.isArray(badges) ? badges : []).map(b => String(b));
    setEarnedBadges(stringBadges);

    sessionStorage.setItem('voyage_progressor_id', id);
    sessionStorage.setItem('voyage_progressor_name', newName);
    sessionStorage.setItem('voyage_completed_levels', JSON.stringify(stringLevels));
    sessionStorage.setItem('voyage_assigned_levels', JSON.stringify(stringAssigned));
    sessionStorage.setItem('voyage_earned_badges', JSON.stringify(stringBadges));
  }, []);

  const setProgressor = useCallback(async (id: string) => {
    if (!id || progressorId === id) return;

    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) {
        console.error('Authentication required to load progressor profile');
        resetSession();
        return;
      }

      const { data, error } = await supabase
        .from('progressors')
        .select('name, completed_levels, assigned_levels, earned_badges, auth_user_id')
        .eq('id', id)
        .single();

      if (error || !data) {
        console.error('Error fetching progressor profile:', error?.message || 'Not found');
        resetSession();
        return;
      }

      if (data.auth_user_id !== user.id) {
        console.error('Unauthorized progressor access attempt');
        resetSession();
        return;
      }

      updateSession(
        id,
        data.name || '',
        data.completed_levels || [],
        data.assigned_levels || [],
        data.earned_badges || []
      );
    } catch (err) {
      console.error('Failed to set progressor:', err);
      resetSession();
    }
  }, [progressorId, resetSession, updateSession]);

  const saveGameResult = useCallback(async (
    gameId: string,
    level: number,
    _score: number,
    accuracy: number,
    _timeTaken: string,
    _totalQuestions: number
  ): Promise<string[]> => {
    const activeId = progressorId || 'demo';

    if (!isValidGameId(gameId) || !Number.isInteger(level) || level < 1 || level > 20) {
      console.error('Invalid gameId or level for saveGameResult');
      return completedLevels;
    }

    const clampedAccuracy = Math.max(0, Math.min(100, accuracy));

    try {
      if (activeId !== 'demo') {
        const owned = await verifyProgressorOwnership(activeId);
        if (!owned) {
          console.error('Unauthorized: progressor does not belong to current user');
          return completedLevels;
        }
      }

      if (clampedAccuracy >= 60) {
        let baseCompleted = completedLevels;
        let baseAssigned = assignedLevels;

        if (activeId !== 'demo') {
          const { data: latestProfile } = await supabase
            .from('progressors')
            .select('completed_levels, assigned_levels')
            .eq('id', activeId)
            .maybeSingle();

          if (latestProfile) {
            baseCompleted = Array.isArray(latestProfile.completed_levels)
              ? latestProfile.completed_levels.map(String)
              : baseCompleted;
            baseAssigned = Array.isArray(latestProfile.assigned_levels)
              ? latestProfile.assigned_levels.map(String)
              : baseAssigned;
          }
        }

        if (activeId !== 'demo' && !isLevelUnlockedForProgressor(gameId, level, baseCompleted, baseAssigned)) {
          console.error('Unauthorized: level is not unlocked or assigned');
          return baseCompleted;
        }

        const aliases = getGameIdAliases(gameId);
        const matchingAssignedKey = aliases
          .map((alias) => `${alias}-${level}`)
          .find((k) => baseAssigned.includes(k));
        const canonicalGameId = getCanonicalRouteGameId(gameId);
        const compositeKey = level >= 3 && matchingAssignedKey ? matchingAssignedKey : `${canonicalGameId}-${level}`;

        const nextKeys = [compositeKey];
        if (canonicalGameId === 'sound-sync') {
          const legacyKey = `sound-synk-${level}`;
          if (!baseCompleted.includes(legacyKey)) {
            nextKeys.push(legacyKey);
          }
        }

        const updatedLevels = [...baseCompleted];
        for (const key of nextKeys) {
          if (!updatedLevels.includes(key)) {
            updatedLevels.push(key);
          }
        }

        setCompletedLevels(updatedLevels);
        sessionStorage.setItem('voyage_completed_levels', JSON.stringify(updatedLevels));

        if (activeId !== 'demo') {
          const { error: progressorError } = await supabase
            .from('progressors')
            .update({ completed_levels: updatedLevels })
            .eq('id', activeId);

          if (progressorError) {
            console.error('Failed to update progressor levels in Supabase:', progressorError.message);
          }
        }

        return updatedLevels;
      }
      return completedLevels;
    } catch (err) {
      console.error('Failed to save game result:', err);
      return completedLevels;
    }
  }, [progressorId, completedLevels, assignedLevels]);

  const awardBadgeToUser = useCallback(async (
    gameId: string,
    completedLevelsOverride?: string[]
  ): Promise<boolean> => {
    const activeId = progressorId || 'demo';
    if (!isValidGameId(gameId)) {
      console.error('Invalid gameId for badge award');
      return false;
    }
    const canonicalGameId = getCanonicalRouteGameId(gameId);
    const badgeId = `${canonicalGameId}-master`;

    try {
      if (activeId !== 'demo') {
        const owned = await verifyProgressorOwnership(activeId);
        if (!owned) {
          console.error('Unauthorized: progressor does not belong to current user');
          return false;
        }
      }

      let currentBadges = [...earnedBadges];
      let currentCompleted = completedLevelsOverride ? [...completedLevelsOverride] : [...completedLevels];

      if (activeId !== 'demo') {
        const { data, error } = await supabase
          .from('progressors')
          .select('earned_badges, completed_levels')
          .eq('id', activeId)
          .single();

        if (!error && data) {
          currentBadges = Array.isArray(data.earned_badges) ? data.earned_badges.map(String) : [];
          if (!completedLevelsOverride && Array.isArray(data.completed_levels)) {
            currentCompleted = data.completed_levels.map(String);
          }
        }
      }

      const maxLevels = getMaxLevelForGame(gameId);
      if (!hasCompletedAllLevelsForGame(currentCompleted, gameId, maxLevels)) {
        return false;
      }

      if (hasBadgeKey(currentBadges, gameId)) return false;

      const updatedBadges = [...currentBadges, badgeId];
      setEarnedBadges(updatedBadges);
      sessionStorage.setItem('voyage_earned_badges', JSON.stringify(updatedBadges));

      if (activeId !== 'demo') {
        const { error: progressorError } = await supabase
          .from('progressors')
          .update({ earned_badges: updatedBadges })
          .eq('id', activeId);

        if (progressorError) {
          console.error('Failed to update progressor badges in Supabase:', progressorError.message);
          return false;
        }
        void triggerPushNotification('progress_update', { progressorId: activeId, badgeEarned: true });
      }
      return true;
    } catch (err) {
      console.error('Failed to award badge:', err);
      return false;
    }
  }, [progressorId, earnedBadges, completedLevels]);

  return (
    <GameSessionContext.Provider
      value={{
        progressorId,
        name,
        completedLevels,
        assignedLevels,
        earnedBadges,
        setProgressor,
        saveGameResult,
        awardBadgeToUser,
        updateSession,
        resetSession,
      }}
    >
      {children}
    </GameSessionContext.Provider>
  );
};

export const useGameSession = () => {
  const context = useContext(GameSessionContext);
  if (!context) {
    throw new Error('useGameSession must be used within a GameSessionProvider');
  }
  return context;
};
