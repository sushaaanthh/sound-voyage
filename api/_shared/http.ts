import crypto from 'node:crypto';
import { getAppOriginConfig, isProdEnvironment } from './env.js';

export function getRequestId(req: any): string {
  const existing = req?.headers?.['x-request-id'] || req?.headers?.['x-vercel-id'];
  if (typeof existing === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(existing.trim())) {
    return existing.trim();
  }
  return crypto.randomUUID();
}

export function setStandardSecurityHeaders(res: any, requestId: string): void {
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
}

export function resolveCorsOrigin(req: any): { allowed: boolean; originHeader: string | null } {
  const rawOrigin = req?.headers?.origin;
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return { allowed: true, originHeader: null };
  }

  const requestOrigin = rawOrigin.replace(/\/+$/, '');
  const configured = getAppOriginConfig()
    .split(',')
    .map((o: string) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.length > 0) {
    if (configured.includes(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    if (!isProdEnvironment() && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    return { allowed: false, originHeader: null };
  }

  const host = req?.headers?.host;
  if (host && (requestOrigin === `https://${host}` || requestOrigin === `http://${host}`)) {
    return { allowed: true, originHeader: requestOrigin };
  }

  return { allowed: false, originHeader: null };
}

export function applyCorsHeaders(
  res: any,
  originHeader: string | null,
  options: { methods: string; headers?: string }
): void {
  if (originHeader) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', options.methods);
  if (options.headers) {
    res.setHeader('Access-Control-Allow-Headers', options.headers);
  }
}

export type JsonBodyParseResult =
  | { ok: true; data: Record<string, any> }
  | { ok: false; status: 400 | 413 | 415; error: string };

export function parseJsonObjectBody(
  req: any,
  options: { maxBytes?: number; requireContentTypeHeader?: boolean } = {}
): JsonBodyParseResult {
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const contentType = req?.headers?.['content-type'];

  if (typeof contentType === 'string') {
    if (!contentType.toLowerCase().includes('application/json')) {
      return { ok: false, status: 415, error: 'Content-Type must be application/json' };
    }
  } else if (options.requireContentTypeHeader) {
    return { ok: false, status: 415, error: 'Content-Type must be application/json' };
  }

  let body: unknown = req?.body;
  if (Buffer.isBuffer(body)) {
    if (body.byteLength > maxBytes) {
      return { ok: false, status: 413, error: 'Request payload exceeds allowed size' };
    }
    body = body.toString('utf8');
  }

  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      return { ok: false, status: 413, error: 'Request payload exceeds allowed size' };
    }
    try {
      body = body.trim() ? JSON.parse(body) : null;
    } catch {
      return { ok: false, status: 400, error: 'Malformed JSON body' };
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Invalid request body' };
  }

  return { ok: true, data: body as Record<string, any> };
}

export function getSafeErrorName(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  return ['Error', 'TypeError', 'AbortError', 'TimeoutError'].includes(error.name)
    ? error.name
    : 'UnknownError';
}

export function getSafeErrorMessage(error: unknown): string | undefined {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error && typeof (error as any).message === 'string'
        ? (error as any).message
        : typeof error === 'string'
          ? error
          : undefined;
  if (!message) return undefined;
  return message
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/([?&](?:access_token|token|key|secret|password)=)[^&\s]*/gi, '$1[REDACTED]')
    .replace(
      /\b(access[_-]?token|api[_-]?key|token|secret|password|service[_-]?role[_-]?key)\b(\s*[:=]\s*)["']?[^"'\s,;)}]+/gi,
      '$1$2[REDACTED]'
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[REDACTED_VALUE]')
    .slice(0, 240);
}
