import { clearTTSAudioCache } from '@/lib/ttsClient';

const SESSION_STORAGE_KEYS = [
  'voyage_progressor_id',
  'voyage_progressor_name',
  'voyage_completed_levels',
  'voyage_assigned_levels',
  'voyage_earned_badges',
];

export const ALLOWED_GAME_IDS = [
  'sound-pop',
  'phoneme-pop',
  'sound-pilot',
  'position-pilot',
  'sound-trail',
  'sound-synk',
  'sound-sync',
  'sound-sorter',
] as const;

export function clearVoyageSessionStorage(): void {
  try {
    for (const key of SESSION_STORAGE_KEYS) {
      sessionStorage.removeItem(key);
    }
    clearTTSAudioCache();
  } catch {
    // Ignore storage access errors in restricted browser contexts
  }
}

export function validatePasswordStrength(password: string): string | null {
  if (!password || password.length < 8) {
    return 'Password must be at least 8 characters long and include uppercase, lowercase, and a number.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must be at least 8 characters long and include uppercase, lowercase, and a number.';
  }
  return null;
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

const GAME_MAX_LEVELS: Record<string, number> = {
  'sound-pop': 10,
  'phoneme-pop': 10,
  'sound-pilot': 10,
  'position-pilot': 10,
  'sound-trail': 10,
  'sound-synk': 10,
  'sound-sync': 10,
  'sound-sorter': 10,
};

export function normalizeGameId(gameId: string): string {
  if (gameId === 'phoneme-pop') return 'sound-pop';
  if (gameId === 'position-pilot') return 'sound-pilot';
  if (gameId === 'sound-sync') return 'sound-synk';
  return gameId;
}

export function getCanonicalRouteGameId(gameId: string): string {
  if (gameId === 'phoneme-pop') return 'sound-pop';
  if (gameId === 'position-pilot') return 'sound-pilot';
  if (gameId === 'sound-synk') return 'sound-sync';
  return gameId;
}

export function getGameIdAliases(gameId: string): string[] {
  const canonical = normalizeGameId(gameId);
  if (canonical === 'sound-pop') return ['sound-pop', 'phoneme-pop'];
  if (canonical === 'sound-pilot') return ['sound-pilot', 'position-pilot'];
  if (canonical === 'sound-synk') return ['sound-synk', 'sound-sync'];
  return [gameId];
}

export function hasLevelKey(keys: readonly string[], gameId: string, level: number): boolean {
  const aliases = getGameIdAliases(gameId);
  return aliases.some((alias) => keys.includes(`${alias}-${level}`));
}

export function hasBadgeKey(badges: readonly string[], gameId: string): boolean {
  const aliases = getGameIdAliases(gameId);
  return aliases.some((alias) => badges.includes(`${alias}-master`));
}

export function hasCompletedAllLevelsForGame(
  completedLevels: readonly string[],
  gameId: string,
  totalLevels: number = getMaxLevelForGame(gameId)
): boolean {
  if (!isValidGameId(gameId) || !Number.isInteger(totalLevels) || totalLevels < 1) {
    return false;
  }
  const safeCompleted = Array.isArray(completedLevels) ? completedLevels : [];
  for (let lvl = 1; lvl <= totalLevels; lvl++) {
    if (!hasLevelKey(safeCompleted, gameId, lvl)) {
      return false;
    }
  }
  return true;
}

export function getMaxLevelForGame(gameId: string): number {
  return GAME_MAX_LEVELS[gameId] ?? 10;
}

export function isValidGameId(gameId: string): boolean {
  return (ALLOWED_GAME_IDS as readonly string[]).includes(gameId);
}

export function isSafeAvatarUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLevelUnlockedForProgressor(
  gameId: string,
  levelNum: number,
  completedLevels: string[],
  assignedLevels: string[]
): boolean {
  if (!isValidGameId(gameId)) {
    return false;
  }
  const maxLevel = getMaxLevelForGame(gameId);
  if (!Number.isInteger(levelNum) || levelNum < 1 || levelNum > maxLevel) {
    return false;
  }
  if (levelNum === 1) return true;

  const safeCompleted = Array.isArray(completedLevels) ? completedLevels : [];
  const safeAssigned = Array.isArray(assignedLevels) ? assignedLevels : [];

  const getKeysForLevel = (lvl: number) => {
    return getGameIdAliases(gameId).map((alias) => `${alias}-${lvl}`);
  };

  const currentKeys = getKeysForLevel(levelNum);
  // Completed levels remain replayable
  if (currentKeys.some((k) => safeCompleted.includes(k))) {
    return true;
  }

  if (levelNum === 2) {
    const prevKeys = getKeysForLevel(1);
    return prevKeys.some((k) => safeCompleted.includes(k));
  }

  return currentKeys.some((k) => safeAssigned.includes(k));
}

export function generateSecureProgressorId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const length = 6;
  const randomBytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < length; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < length; i++) {
    suffix += alphabet[randomBytes[i] % alphabet.length];
  }
  return `PRG-${suffix}`;
}
