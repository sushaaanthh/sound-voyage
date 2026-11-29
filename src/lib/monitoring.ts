import { supabase } from '@/lib/supabase';

export type SecurityEventType =
  | 'auth_login_success'
  | 'auth_login_failure'
  | 'auth_signup_success'
  | 'auth_signup_failure'
  | 'auth_logout'
  | 'password_recovery_requested'
  | 'password_updated'
  | 'access_denied'
  | 'client_runtime_error';

export type TelemetryKind =
  | 'runtime_error'
  | 'unhandled_rejection'
  | 'api_error'
  | 'db_error'
  | 'auth_error';

const TELEMETRY_WINDOW_MS = 60_000;
const MAX_TELEMETRY_PER_WINDOW = 10;
let telemetryWindowStart = 0;
let telemetryCount = 0;
let globalMonitoringInitialized = false;

export function scrubTelemetryText(input: unknown, maxLen = 240): string {
  const raw =
    input instanceof Error
      ? input.message
      : typeof input === 'string'
        ? input
        : typeof input === 'object' && input !== null && 'message' in input
          ? String((input as { message: unknown }).message)
          : String(input ?? '');

  return raw
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/g, '[JWT_REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL_REDACTED]')
    .trim()
    .slice(0, maxLen);
}

function canEmitTelemetry(): boolean {
  const now = Date.now();
  if (now - telemetryWindowStart > TELEMETRY_WINDOW_MS) {
    telemetryWindowStart = now;
    telemetryCount = 0;
  }
  if (telemetryCount >= MAX_TELEMETRY_PER_WINDOW) {
    return false;
  }
  telemetryCount += 1;
  return true;
}

export function reportRuntimeError(
  source: string,
  error: unknown,
  kind: TelemetryKind = 'runtime_error'
): void {
  if (typeof window === 'undefined' || !canEmitTelemetry()) return;

  try {
    const payload = JSON.stringify({
      kind,
      source: scrubTelemetryText(source, 64) || 'app',
      name: error instanceof Error ? scrubTelemetryText(error.name, 64) || 'Error' : 'Error',
      message: scrubTelemetryText(error, 280) || 'Unexpected error',
      route: window.location.pathname.slice(0, 120),
    });

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      const sent = navigator.sendBeacon('/api/telemetry', blob);
      if (sent) return;
    }

    if (typeof fetch === 'function') {
      void fetch('/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Monitoring must never interrupt user workflows
  }
}

export function recordSecurityEvent(
  eventType: SecurityEventType,
  status: 'success' | 'failure' | 'denied',
  options?: {
    targetType?: string;
    targetId?: string;
    metadata?: Record<string, string | number | boolean | null>;
  }
): void {
  try {
    void Promise.resolve(
      supabase.rpc('log_security_event', {
        p_event_type: eventType,
        p_status: status,
        p_target_type: options?.targetType ?? null,
        p_target_id: options?.targetId ?? null,
        p_metadata: options?.metadata ?? {},
      })
    ).catch(() => {});
  } catch {
    // Audit logging must remain non-blocking
  }
}

export function initGlobalErrorMonitoring(): void {
  if (typeof window === 'undefined' || globalMonitoringInitialized) return;
  globalMonitoringInitialized = true;

  window.addEventListener('error', (event) => {
    reportRuntimeError('window.error', event.error || event.message, 'runtime_error');
  });

  window.addEventListener('unhandledrejection', (event) => {
    reportRuntimeError('window.unhandledrejection', event.reason, 'unhandled_rejection');
  });
}
