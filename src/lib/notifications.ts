import type { SupabaseClient } from '@supabase/supabase-js';
import { getCanonicalRouteGameId, isValidGameId, normalizeGameId } from '@/lib/security';

export type NotificationKind = 'assignment' | 'badge';

export interface ProgressorNotification {
  id: string;
  key: string;
  kind: NotificationKind;
  text: string;
  read: boolean;
  gameId: string;
  levelNum?: number;
  badgeId?: string;
}

export interface PersistedNotificationState {
  readKeys: string[];
  viewedBadgeIds: string[];
}

export const DEFAULT_GAME_NAMES: Record<string, string> = {
  'sound-pop': 'Sound Pop',
  'sound-pilot': 'Sound Pilot',
  'sound-trail': 'Sound Trail',
  'sound-sync': 'Sound Sync',
  'sound-synk': 'Sound Sync',
  'sound-sorter': 'Sound Sorter',
};

const READ_NOTIFS_STORAGE_PREFIX = 'voyage_read_notifications_';
const LEGACY_ASSIGNMENTS_STORAGE_PREFIX = 'voyage_read_assignments_';

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    if (typeof val === 'string' && val.length > 0 && !seen.has(val)) {
      seen.add(val);
      result.push(val);
    }
  }
  return result;
}

export function getCanonicalBadgeKey(badgeId: string): string {
  const trimmed = badgeId.trim();
  if (trimmed.endsWith('-master')) {
    const rawGameId = trimmed.slice(0, -'-master'.length);
    return `${getCanonicalRouteGameId(rawGameId)}-master`;
  }
  return trimmed;
}

export function getAssignmentNotificationKey(rawGameId: string, levelNum: number): string {
  return `assignment:${getCanonicalRouteGameId(rawGameId)}-${levelNum}`;
}

export function getBadgeNotificationKey(badgeId: string): string {
  return `badge:${getCanonicalBadgeKey(badgeId)}`;
}

export function getGameDisplayName(
  rawGameId: string,
  customNames?: Record<string, string>
): string {
  const canonical = getCanonicalRouteGameId(rawGameId);
  const normalized = normalizeGameId(rawGameId);
  return (
    customNames?.[canonical] ||
    customNames?.[normalized] ||
    DEFAULT_GAME_NAMES[canonical] ||
    DEFAULT_GAME_NAMES[normalized] ||
    canonical
  );
}

function isKeyInReadSet(
  canonicalKey: string,
  readSet: ReadonlySet<string>,
  legacyRawKey?: string
): boolean {
  if (readSet.has(canonicalKey)) return true;
  if (legacyRawKey && readSet.has(legacyRawKey)) return true;
  if (canonicalKey.startsWith('assignment:')) {
    const bare = canonicalKey.slice('assignment:'.length);
    if (readSet.has(bare)) return true;
  }
  return false;
}

export function buildProgressorNotifications(params: {
  assignedLevels: readonly string[];
  earnedBadges: readonly string[];
  readKeys: readonly string[];
  gameNames?: Record<string, string>;
}): ProgressorNotification[] {
  const { assignedLevels, earnedBadges, readKeys, gameNames } = params;
  const normalizedReadKeys = readKeys.map((k) => {
    if (k.startsWith('badge:')) {
      return getBadgeNotificationKey(k.slice('badge:'.length));
    }
    return k;
  });
  const readSet = new Set<string>([...readKeys, ...normalizedReadKeys]);
  const seenKeys = new Set<string>();
  const items: ProgressorNotification[] = [];

  for (const levelKey of assignedLevels) {
    const lastDashIndex = levelKey.lastIndexOf('-');
    if (lastDashIndex <= 0) continue;
    const rawGameId = levelKey.substring(0, lastDashIndex);
    const levelNum = parseInt(levelKey.substring(lastDashIndex + 1), 10);
    if (!isValidGameId(rawGameId) || !Number.isInteger(levelNum) || levelNum < 1 || levelNum > 20) {
      continue;
    }

    const canonicalGameId = getCanonicalRouteGameId(rawGameId);
    const key = getAssignmentNotificationKey(canonicalGameId, levelNum);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const gameName = getGameDisplayName(canonicalGameId, gameNames);
    items.push({
      id: key,
      key,
      kind: 'assignment',
      text: `New assignment: ${gameName} - Level ${levelNum}`,
      read: isKeyInReadSet(key, readSet, levelKey),
      gameId: canonicalGameId,
      levelNum,
    });
  }

  for (const rawBadgeId of earnedBadges) {
    if (typeof rawBadgeId !== 'string' || !rawBadgeId.trim()) continue;
    const canonicalBadgeId = getCanonicalBadgeKey(rawBadgeId);
    const rawGameId = canonicalBadgeId.endsWith('-master')
      ? canonicalBadgeId.slice(0, -'-master'.length)
      : canonicalBadgeId;
    const canonicalGameId = getCanonicalRouteGameId(rawGameId);
    const key = getBadgeNotificationKey(canonicalBadgeId);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const gameName = getGameDisplayName(canonicalGameId, gameNames);
    items.push({
      id: key,
      key,
      kind: 'badge',
      text: `Master Navigator badge earned: ${gameName} — All 10 levels completed!`,
      read: isKeyInReadSet(key, readSet, rawBadgeId),
      gameId: canonicalGameId,
      badgeId: canonicalBadgeId,
    });
  }

  return items;
}

export function getUnreadNotificationCount(
  notifications: readonly ProgressorNotification[]
): number {
  return notifications.reduce((count, n) => (n.read ? count : count + 1), 0);
}

export function getUnseenBadgeIds(
  earnedBadges: readonly string[],
  viewedBadgeIds: readonly string[]
): string[] {
  const viewedSet = new Set(viewedBadgeIds.map(getCanonicalBadgeKey));
  const unseen: string[] = [];
  const seen = new Set<string>();
  for (const badgeId of earnedBadges) {
    const canonical = getCanonicalBadgeKey(badgeId);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      if (!viewedSet.has(canonical)) {
        unseen.push(canonical);
      }
    }
  }
  return unseen;
}

export function markNotificationRead(
  state: PersistedNotificationState,
  notif: Pick<ProgressorNotification, 'key' | 'kind' | 'badgeId'>
): PersistedNotificationState {
  const nextReadKeys = uniqueStrings([...state.readKeys, notif.key]);
  const nextViewedBadges =
    notif.kind === 'badge' && notif.badgeId
      ? uniqueStrings([...state.viewedBadgeIds, getCanonicalBadgeKey(notif.badgeId)])
      : [...state.viewedBadgeIds];

  return {
    readKeys: nextReadKeys,
    viewedBadgeIds: nextViewedBadges,
  };
}

export function markAllBadgesViewed(
  state: PersistedNotificationState,
  earnedBadges: readonly string[]
): PersistedNotificationState {
  const canonicalBadges = uniqueStrings(earnedBadges.map(getCanonicalBadgeKey));
  const badgeNotifKeys = canonicalBadges.map((b) => getBadgeNotificationKey(b));
  return {
    readKeys: uniqueStrings([...state.readKeys, ...badgeNotifKeys]),
    viewedBadgeIds: uniqueStrings([...state.viewedBadgeIds, ...canonicalBadges]),
  };
}

export function markAllNotificationsRead(
  state: PersistedNotificationState,
  notifications: readonly ProgressorNotification[]
): PersistedNotificationState {
  const allKeys = notifications.map((n) => n.key);
  const allBadgeIds = notifications
    .filter((n) => n.kind === 'badge' && n.badgeId)
    .map((n) => getCanonicalBadgeKey(n.badgeId as string));
  return {
    readKeys: uniqueStrings([...state.readKeys, ...allKeys]),
    viewedBadgeIds: uniqueStrings([...state.viewedBadgeIds, ...allBadgeIds]),
  };
}

export function mergeNotificationStates(
  ...states: Array<Partial<PersistedNotificationState> | null | undefined>
): PersistedNotificationState {
  const readKeys: string[] = [];
  const viewedBadgeIds: string[] = [];

  for (const st of states) {
    if (!st) continue;
    if (Array.isArray(st.readKeys)) {
      readKeys.push(...st.readKeys);
    }
    if (Array.isArray(st.viewedBadgeIds)) {
      viewedBadgeIds.push(...st.viewedBadgeIds.map(getCanonicalBadgeKey));
    }
  }

  return {
    readKeys: uniqueStrings(readKeys),
    viewedBadgeIds: uniqueStrings(viewedBadgeIds),
  };
}

export function readStoredNotificationState(progressorId: string): PersistedNotificationState {
  if (!progressorId || typeof localStorage === 'undefined') {
    return { readKeys: [], viewedBadgeIds: [] };
  }

  let storedState: Partial<PersistedNotificationState> | null = null;
  let legacyReadKeys: string[] = [];

  try {
    const raw = localStorage.getItem(`${READ_NOTIFS_STORAGE_PREFIX}${progressorId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        storedState = {
          readKeys: Array.isArray(parsed.readKeys) ? parsed.readKeys : [],
          viewedBadgeIds: Array.isArray(parsed.viewedBadgeIds) ? parsed.viewedBadgeIds : [],
        };
      }
    }
  } catch {
    // Ignore malformed localStorage state
  }

  try {
    const legacyRaw = localStorage.getItem(`${LEGACY_ASSIGNMENTS_STORAGE_PREFIX}${progressorId}`);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (Array.isArray(parsed)) {
        legacyReadKeys = parsed.filter((item): item is string => typeof item === 'string');
      }
    }
  } catch {
    // Ignore malformed legacy localStorage state
  }

  return mergeNotificationStates(storedState, { readKeys: legacyReadKeys, viewedBadgeIds: [] });
}

export function writeStoredNotificationState(
  progressorId: string,
  state: PersistedNotificationState
): void {
  if (!progressorId || typeof localStorage === 'undefined') return;
  const cleanState: PersistedNotificationState = {
    readKeys: uniqueStrings(state.readKeys),
    viewedBadgeIds: uniqueStrings(state.viewedBadgeIds.map(getCanonicalBadgeKey)),
  };

  try {
    localStorage.setItem(
      `${READ_NOTIFS_STORAGE_PREFIX}${progressorId}`,
      JSON.stringify(cleanState)
    );
    localStorage.setItem(
      `${LEGACY_ASSIGNMENTS_STORAGE_PREFIX}${progressorId}`,
      JSON.stringify(cleanState.readKeys)
    );
  } catch {
    // Ignore storage quota/access errors
  }
}

export async function fetchRemoteNotificationState(
  supabaseClient: Pick<SupabaseClient, 'auth'>,
  progressorId: string
): Promise<PersistedNotificationState> {
  if (!progressorId) return { readKeys: [], viewedBadgeIds: [] };
  try {
    const { data, error } = await supabaseClient.auth.getUser();
    if (error || !data?.user?.user_metadata) {
      return { readKeys: [], viewedBadgeIds: [] };
    }
    const meta = data.user.user_metadata as Record<string, unknown>;
    const readMap = (meta.voyage_read_notifications_by_progressor ?? {}) as Record<string, unknown>;
    const badgeMap = (meta.voyage_viewed_badges_by_progressor ?? {}) as Record<string, unknown>;

    const readKeys = Array.isArray(readMap[progressorId])
      ? (readMap[progressorId] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];
    const viewedBadgeIds = Array.isArray(badgeMap[progressorId])
      ? (badgeMap[progressorId] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];

    return mergeNotificationStates({ readKeys, viewedBadgeIds });
  } catch {
    return { readKeys: [], viewedBadgeIds: [] };
  }
}

export async function saveRemoteNotificationState(
  supabaseClient: Pick<SupabaseClient, 'auth'>,
  progressorId: string,
  state: PersistedNotificationState
): Promise<void> {
  if (!progressorId) return;
  try {
    const { data } = await supabaseClient.auth.getUser();
    const existingMeta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
    const existingReadMap =
      existingMeta.voyage_read_notifications_by_progressor &&
      typeof existingMeta.voyage_read_notifications_by_progressor === 'object'
        ? (existingMeta.voyage_read_notifications_by_progressor as Record<string, string[]>)
        : {};
    const existingBadgeMap =
      existingMeta.voyage_viewed_badges_by_progressor &&
      typeof existingMeta.voyage_viewed_badges_by_progressor === 'object'
        ? (existingMeta.voyage_viewed_badges_by_progressor as Record<string, string[]>)
        : {};

    const merged = mergeNotificationStates(
      {
        readKeys: existingReadMap[progressorId] ?? [],
        viewedBadgeIds: existingBadgeMap[progressorId] ?? [],
      },
      state
    );

    await supabaseClient.auth.updateUser({
      data: {
        voyage_read_notifications_by_progressor: {
          ...existingReadMap,
          [progressorId]: merged.readKeys,
        },
        voyage_viewed_badges_by_progressor: {
          ...existingBadgeMap,
          [progressorId]: merged.viewedBadgeIds,
        },
      },
    });
  } catch {
    // Graceful no-op when offline or session unavailable
  }
}
