import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig } from './env.js';
import type { ServerSupabaseClient } from './supabase.js';

const DEFAULT_AUTH_TIMEOUT_MS = 5000;

export function extractBearerToken(req: any): string | null {
  const raw = req?.headers?.authorization ?? req?.headers?.Authorization;
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith('Bearer ')) return null;
  const token = raw.slice(7).trim();
  if (!token || token.length > 4096 || /\s/.test(token) || token.split('.').length !== 3) {
    return null;
  }
  return token;
}

export function createUserSupabaseClient(
  token: string,
  timeoutMs = DEFAULT_AUTH_TIMEOUT_MS
): ServerSupabaseClient | null {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) return null;

  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
    },
  });
}

export function createServiceRoleClient(timeoutMs = DEFAULT_AUTH_TIMEOUT_MS): ServerSupabaseClient | null {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) return null;

  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
    },
  });
}

export async function verifySupabaseToken(
  token: string,
  timeoutMs = DEFAULT_AUTH_TIMEOUT_MS
): Promise<{ authenticated: boolean; userId?: string; email?: string; client?: ServerSupabaseClient }> {
  try {
    const { url, anonKey } = getSupabaseConfig();
    if (!url || !anonKey) return { authenticated: false };
    if (!token || token.length > 4096 || token.split('.').length !== 3) {
      return { authenticated: false };
    }
    const client: ServerSupabaseClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: { Authorization: `Bearer ${token}` },
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
      },
    });
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) return { authenticated: false };
    return { authenticated: true, userId: user.id, email: user.email, client };
  } catch {
    return { authenticated: false };
  }
}

export interface MaintenanceCache {
  checkedAt: number;
  maintenanceMode: boolean;
  message: string;
}

export async function checkMaintenanceMode(
  token: string,
  cacheRef?: { current: MaintenanceCache | null },
  timeoutMs = DEFAULT_AUTH_TIMEOUT_MS
): Promise<{ active: boolean; message: string }> {
  const now = Date.now();
  if (cacheRef?.current && now - cacheRef.current.checkedAt < 15000) {
    return { active: cacheRef.current.maintenanceMode, message: cacheRef.current.message };
  }
  try {
    const client = createUserSupabaseClient(token, timeoutMs);
    if (!client) return { active: false, message: '' };
    const { data, error } = await client.rpc('get_public_platform_config');
    if (error || !Array.isArray(data) || !data[0]) {
      return { active: false, message: '' };
    }
    const maintenanceMode = Boolean(data[0].maintenance_mode);
    const message =
      typeof data[0].maintenance_message === 'string' && data[0].maintenance_message.trim()
        ? data[0].maintenance_message.trim()
        : 'Sound Voyage is currently undergoing scheduled maintenance.';
    if (cacheRef) {
      cacheRef.current = { checkedAt: now, maintenanceMode, message };
    }
    return { active: maintenanceMode, message };
  } catch {
    return { active: false, message: '' };
  }
}
