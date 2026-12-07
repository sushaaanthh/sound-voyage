import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig, getUpstashConfig, isProductionStrictRateLimit } from './env.js';
import { getSafeErrorMessage, getSafeErrorName } from './http.js';

export type MemoryRateLimitEntry = { count: number; resetAt: number };

export type RateLimitDiagnostic = {
  provider: 'upstash' | 'supabase';
  outcome: 'not_configured' | 'failed';
  reason: string;
  missingEnv?: string[];
  httpStatus?: number;
  errorCode?: string;
  errorName?: string;
  errorMessage?: string;
  commandIndex?: number;
};

export type RateLimitDecision = {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
  unavailable?: boolean;
  diagnostics?: RateLimitDiagnostic[];
};

export function checkMemoryRateLimit(
  store: Map<string, MemoryRateLimitEntry>,
  key: string,
  maxRequests: number,
  windowSeconds: number
): { allowed: boolean; count: number; retryAfterSec: number } {
  const now = Date.now();
  if (store.size > 500) {
    for (const [entryKey, entry] of store.entries()) {
      if (entry.resetAt <= now) store.delete(entryKey);
    }
  }

  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return { allowed: true, count: 1, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      count: existing.count,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, count: existing.count, retryAfterSec: 0 };
}

export async function checkUpstashRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number,
  diagnostics?: RateLimitDiagnostic[]
): Promise<{ allowed: boolean; count: number; retryAfterSec: number } | null> {
  const { url: upstashUrl, token: upstashToken } = getUpstashConfig();
  const missingEnv = [
    ...(!upstashUrl ? ['UPSTASH_REDIS_REST_URL'] : []),
    ...(!upstashToken ? ['UPSTASH_REDIS_REST_TOKEN'] : []),
  ];
  if (missingEnv.length > 0) {
    diagnostics?.push({ provider: 'upstash', outcome: 'not_configured', reason: 'missing_environment', missingEnv });
    return null;
  }

  let response: Response;
  try {
    response = await fetch(`${upstashUrl}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${upstashToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, windowSeconds, 'NX'],
        ['TTL', key],
      ]),
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    const errorName = getSafeErrorName(error);
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: errorName === 'TimeoutError' || errorName === 'AbortError' ? 'request_timeout' : 'network_error',
      errorName,
      errorMessage: getSafeErrorMessage(error),
    });
    return null;
  }

  if (!response.ok) {
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: 'http_error',
      httpStatus: response.status,
    });
    return null;
  }

  let results: unknown;
  try {
    results = await response.json();
  } catch {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_json' });
    return null;
  }

  if (!Array.isArray(results) || results.length < 3) {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_pipeline_response' });
    return null;
  }

  const failedCommandIndex = results.findIndex(
    (result) => result && typeof result === 'object' && 'error' in result
  );
  if (failedCommandIndex >= 0) {
    const failedResult = results[failedCommandIndex];
    diagnostics?.push({
      provider: 'upstash',
      outcome: 'failed',
      reason: 'redis_command_error',
      commandIndex: failedCommandIndex,
      errorMessage: getSafeErrorMessage(
        failedResult && typeof failedResult === 'object' && 'error' in failedResult
          ? (failedResult as any).error
          : undefined
      ),
    });
    return null;
  }

  const count = Number((results[0] as any)?.result);
  if (!Number.isSafeInteger(count) || count <= 0) {
    diagnostics?.push({ provider: 'upstash', outcome: 'failed', reason: 'invalid_counter_value' });
    return null;
  }

  const rawTtl = Number((results[2] as any)?.result);
  const retryAfterSec = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.ceil(rawTtl) : windowSeconds;
  return {
    allowed: count <= maxRequests,
    count,
    retryAfterSec,
  };
}

export async function consumePreAuthRateLimit(params: {
  endpoint: string;
  clientIp: string;
  maxRequests: number;
  windowSeconds: number;
  memoryStore: Map<string, MemoryRateLimitEntry>;
  timeoutMs?: number;
  upstashKey?: string;
  memoryKey?: string;
}): Promise<RateLimitDecision> {
  const {
    endpoint,
    clientIp,
    maxRequests,
    windowSeconds,
    memoryStore,
    timeoutMs = 5000,
    upstashKey = `rl:preauth:${endpoint}:${clientIp}`,
    memoryKey = `preauth:${endpoint}:${clientIp}`,
  } = params;
  const diagnostics: RateLimitDiagnostic[] = [];
  const upstash = await checkUpstashRateLimit(upstashKey, maxRequests, windowSeconds, diagnostics);
  if (upstash) return upstash;

  const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig();
  const missingSupabaseEnv = [
    ...(!supabaseUrl ? ['DB_URL or VITE_DB_URL'] : []),
    ...(!serviceRoleKey ? ['SUPABASE_SERVICE_ROLE_KEY'] : []),
  ];

  if (missingSupabaseEnv.length > 0) {
    diagnostics.push({
      provider: 'supabase',
      outcome: 'not_configured',
      reason: 'missing_environment',
      missingEnv: missingSupabaseEnv,
    });
  } else {
    try {
      const adminClient = createClient<any>(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
        },
      });
      const { data, error } = await adminClient.rpc('consume_preauth_rate_limit', {
        p_endpoint: endpoint,
        p_client_key: clientIp,
        p_max_requests: maxRequests,
        p_window_seconds: windowSeconds,
      });
      if (error) {
        const errorCode =
          typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : undefined;
        diagnostics.push({
          provider: 'supabase',
          outcome: 'failed',
          reason: 'rpc_error',
          errorCode,
          errorMessage: getSafeErrorMessage(error.message),
        });
      } else if (data && typeof data.allowed === 'boolean') {
        return {
          allowed: data.allowed,
          count: Number(data.count ?? 0),
          retryAfterSec: Number(data.retry_after_sec ?? windowSeconds),
        };
      } else {
        diagnostics.push({ provider: 'supabase', outcome: 'failed', reason: 'invalid_rpc_response' });
      }
    } catch (error) {
      diagnostics.push({
        provider: 'supabase',
        outcome: 'failed',
        reason: 'rpc_exception',
        errorName: getSafeErrorName(error),
        errorMessage: getSafeErrorMessage(error),
      });
    }
  }

  if (isProductionStrictRateLimit()) {
    if (diagnostics.length === 0) {
      diagnostics.push({
        provider: 'upstash',
        outcome: 'failed',
        reason: 'provider_returned_no_decision_or_diagnostic',
      });
    }
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true, diagnostics };
  }

  return checkMemoryRateLimit(memoryStore, memoryKey, maxRequests, windowSeconds);
}

export async function consumeUserRateLimit(params: {
  upstashKey: string;
  endpointScope: string;
  userId: string;
  token: string;
  maxRequests: number;
  windowSeconds: number;
  memoryStore: Map<string, MemoryRateLimitEntry>;
  timeoutMs?: number;
  warnPrefix?: string;
}): Promise<RateLimitDecision> {
  const {
    upstashKey,
    endpointScope,
    userId,
    token,
    maxRequests,
    windowSeconds,
    memoryStore,
    timeoutMs = 5000,
    warnPrefix = `[${endpointScope.toUpperCase()}]`,
  } = params;

  const upstash = await checkUpstashRateLimit(upstashKey, maxRequests, windowSeconds);
  if (upstash) return upstash;

  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseConfig();
  if (supabaseUrl && supabaseAnonKey) {
    try {
      const client = createClient<any>(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: { Authorization: `Bearer ${token}` },
          fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
        },
      });
      const { data, error } = await client.rpc('consume_api_rate_limit', {
        p_endpoint: endpointScope,
        p_max_requests: maxRequests,
        p_window_seconds: windowSeconds,
      });

      if (!error && data && typeof data.allowed === 'boolean') {
        return {
          allowed: data.allowed,
          count: Number(data.count ?? 0),
          retryAfterSec: Number(data.retry_after_sec ?? windowSeconds),
        };
      }

      if (error) {
        console.warn(`${warnPrefix} Shared rate-limit RPC unavailable:`, error.code || 'error');
      }
    } catch {
      console.warn(`${warnPrefix} Shared rate-limit check failed`);
    }
  }

  if (isProductionStrictRateLimit()) {
    return { allowed: false, count: 0, retryAfterSec: 15, unavailable: true };
  }

  return checkMemoryRateLimit(memoryStore, `${endpointScope}:${userId}`, maxRequests, windowSeconds);
}

export async function recordApiTelemetryEvent(params: {
  service: 'tts' | 'gemini' | 'push' | 'telemetry' | 'admin';
  outcome: 'success' | 'error' | 'timeout' | 'rate_limited';
  statusCode: number;
  durationMs: number;
  requestId: string;
  errorCode?: string;
}): Promise<void> {
  try {
    const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig();
    if (!supabaseUrl || !serviceRoleKey) return;
    const client = createClient<any>(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2000) }),
      },
    });
    await client.rpc('record_api_telemetry_event', {
      p_service: params.service,
      p_outcome: params.outcome,
      p_status_code: params.statusCode,
      p_duration_ms: params.durationMs,
      p_error_code: params.errorCode ?? null,
      p_request_id: params.requestId,
    });
  } catch {
    // Non-fatal telemetry logging failure
  }
}
